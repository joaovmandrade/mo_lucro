import AsyncStorage from '@react-native-async-storage/async-storage';

import { accumulatePercent } from '@/utils/finance';

import { fetchWithTimeout } from './http';

/**
 * Indicadores de referência (RF-008) obtidos da API pública do Banco Central
 * (SGS — Sistema Gerenciador de Séries Temporais). Não exige chave.
 *
 *   CDI  — série 4391: taxa CDI acumulada no mês, em % a.m.
 *   IPCA — série 433:  variação mensal do IPCA, em %.
 */

export type BenchmarkCode = 'cdi' | 'ipca';

const SERIES: Record<BenchmarkCode, number> = { cdi: 4391, ipca: 433 };

const SGS_URL = 'https://api.bcb.gov.br/dados/serie/bcdata.sgs';

export type MonthlyRate = { month: Date; percent: number };

export type BenchmarkReturn = {
  code: BenchmarkCode;
  /** Variação acumulada no período, em %. */
  percent: number;
  /** Número de meses considerados. */
  months: number;
  /** Último mês com dado publicado (o IPCA sai com cerca de um mês de atraso). */
  lastMonth: Date | null;
};

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

/** A API do Banco Central oscila (503 e timeouts): até 3 tentativas por série. */
const RETRY_DELAYS_MS = [700, 1500];
const REQUEST_TIMEOUT_MS = 8_000;

type CachedSeries = { rates: MonthlyRate[]; at: number };

/** Cópia em memória; a última série obtida também fica no AsyncStorage. */
const memoryCache = new Map<BenchmarkCode, CachedSeries>();

const storageKey = (code: BenchmarkCode) => `benchmark:${code}`;

function formatBcbDate(date: Date): string {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${day}/${month}/${date.getFullYear()}`;
}

/** "01/10/2026" → Date(2026, 9, 1). */
function parseBcbDate(text: string): Date | null {
  const [day, month, year] = text.split('/').map(Number);
  if (!day || !month || !year) return null;
  return new Date(year, month - 1, day);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Falhas passageiras: erro de rede, timeout, 429 e 5xx. Um 4xx não muda ao repetir. */
function isTransient(status: number): boolean {
  return status === 429 || status >= 500;
}

async function fetchWithRetry(url: string): Promise<Response> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    if (attempt > 0) await sleep(RETRY_DELAYS_MS[attempt - 1]);
    try {
      const response = await fetchWithTimeout(url, {}, REQUEST_TIMEOUT_MS);
      if (response.ok) return response;
      lastError = new Error(`Banco Central respondeu ${response.status}`);
      if (!isTransient(response.status)) break;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Falha ao consultar o Banco Central');
}

async function readStored(code: BenchmarkCode): Promise<CachedSeries | null> {
  try {
    const raw = await AsyncStorage.getItem(storageKey(code));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.rates) || typeof parsed?.at !== 'number') return null;
    const rates = parsed.rates
      .map((r: any) => ({ month: new Date(r?.month), percent: Number(r?.percent) }))
      .filter((r: MonthlyRate) => !Number.isNaN(r.month.getTime()) && Number.isFinite(r.percent));
    return rates.length > 0 ? { rates, at: parsed.at } : null;
  } catch {
    return null;
  }
}

async function writeStored(code: BenchmarkCode, entry: CachedSeries): Promise<void> {
  try {
    await AsyncStorage.setItem(storageKey(code), JSON.stringify(entry));
  } catch (error) {
    console.warn('[benchmarkService] não foi possível salvar no aparelho:', error);
  }
}

/** Últimos 10 anos de taxas mensais (a API limita consultas a 10 anos). */
async function downloadMonthlyRates(code: BenchmarkCode): Promise<MonthlyRate[]> {
  const now = new Date();
  const start = new Date(now.getFullYear() - 10, now.getMonth(), 1);
  const url =
    `${SGS_URL}.${SERIES[code]}/dados?formato=json` +
    `&dataInicial=${formatBcbDate(start)}&dataFinal=${formatBcbDate(now)}`;

  const response = await fetchWithRetry(url);
  const json: unknown = await response.json();
  if (!Array.isArray(json)) throw new Error('Resposta inesperada do Banco Central');

  return json
    .map((row: any) => ({
      month: parseBcbDate(String(row?.data ?? '')),
      percent: Number.parseFloat(String(row?.valor ?? '')),
    }))
    .filter((r): r is MonthlyRate => r.month !== null && Number.isFinite(r.percent))
    .sort((a, b) => a.month.getTime() - b.month.getTime());
}

type SeriesResult = CachedSeries & { stale: boolean };

/**
 * Ordem: memória → AsyncStorage (se ainda dentro do TTL) → Banco Central.
 * Se o Banco Central falhar, usa a última série salva no aparelho, mesmo
 * vencida, marcando-a como desatualizada. Sem cópia salva, lança o erro.
 */
async function getMonthlyRates(code: BenchmarkCode): Promise<SeriesResult> {
  const isFresh = (entry: CachedSeries) => Date.now() - entry.at < CACHE_TTL_MS;

  const inMemory = memoryCache.get(code);
  if (inMemory && isFresh(inMemory)) return { ...inMemory, stale: false };

  const stored = inMemory ?? (await readStored(code));
  if (stored && isFresh(stored)) {
    memoryCache.set(code, stored);
    return { ...stored, stale: false };
  }

  try {
    const entry = { rates: await downloadMonthlyRates(code), at: Date.now() };
    memoryCache.set(code, entry);
    await writeStored(code, entry);
    return { ...entry, stale: false };
  } catch (error) {
    if (stored) return { ...stored, stale: true };
    throw error;
  }
}

/**
 * Variação acumulada do indicador desde `since`. Considera os meses completos
 * posteriores ao mês de início: uma compra feita em 15/03 é comparada com o
 * indicador de abril em diante, para não atribuir ao ativo um mês parcial.
 */
export function accumulateSince(rates: MonthlyRate[], since: Date): Omit<BenchmarkReturn, 'code'> {
  const firstMonth = new Date(since.getFullYear(), since.getMonth() + 1, 1);
  const inPeriod = rates.filter((r) => r.month.getTime() >= firstMonth.getTime());

  return {
    percent: accumulatePercent(inPeriod.map((r) => r.percent)),
    months: inPeriod.length,
    lastMonth: inPeriod.length > 0 ? inPeriod[inPeriod.length - 1].month : null,
  };
}

export type BenchmarkSeries = Record<BenchmarkCode, MonthlyRate[]>;

export type BenchmarkData = {
  series: BenchmarkSeries;
  /**
   * Preenchido quando o Banco Central não respondeu e a tela usa a cópia
   * salva no aparelho: data em que essa cópia foi obtida.
   */
  staleSince: Date | null;
};

/**
 * Busca CDI e IPCA juntos. Lança erro só se algum indicador falhar e não
 * houver cópia salva dele — nesse caso a tela mostra o aviso.
 */
export async function getBenchmarks(): Promise<BenchmarkData> {
  const [cdi, ipca] = await Promise.all([getMonthlyRates('cdi'), getMonthlyRates('ipca')]);
  const staleAt = [cdi, ipca].filter((s) => s.stale).map((s) => s.at);

  return {
    series: { cdi: cdi.rates, ipca: ipca.rates },
    staleSince: staleAt.length > 0 ? new Date(Math.min(...staleAt)) : null,
  };
}
