/// <reference types="jest" />
// Os serviços importam o cliente do Supabase; nos testes ele não é usado.
jest.mock('@/lib/supabase', () => ({ supabase: {}, requireUserId: jest.fn() }));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('expo-print', () => ({ printToFileAsync: jest.fn(), printAsync: jest.fn() }));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(), shareAsync: jest.fn() }));

import { accumulateSince } from '@/services/benchmarkService';
import { classify } from '@/services/profileService';
import { buildReportHtml, type ReportData } from '@/services/reportService';

describe('perfil do investidor (RF-010)', () => {
  it.each([
    [[0, 0, 0, 0, 0, 0], 'conservative', 0],
    [[1, 1, 1, 1, 0, 0], 'conservative', 4],
    [[1, 1, 1, 1, 1, 0], 'moderate', 5],
    [[2, 2, 2, 2, 0, 0], 'moderate', 8],
    [[2, 2, 2, 2, 1, 0], 'aggressive', 9],
    [[2, 2, 2, 2, 2, 2], 'aggressive', 12],
  ])('respostas %j → %s (pontuação %d)', (answers, profile, score) => {
    expect(classify(answers)).toEqual({ profile, score });
  });
});

describe('CDI e IPCA acumulados (RF-008)', () => {
  const rates = [
    { month: new Date(2026, 0, 1), percent: 1 },
    { month: new Date(2026, 1, 1), percent: 1 },
    { month: new Date(2026, 2, 1), percent: 1 },
  ];

  it('considera apenas os meses completos após a compra', () => {
    const result = accumulateSince(rates, new Date(2026, 0, 15));
    expect(result.months).toBe(2);
    expect(result.percent).toBeCloseTo(2.01, 10);
    expect(result.lastMonth).toEqual(new Date(2026, 2, 1));
  });

  it('não há comparação para compras feitas no último mês publicado', () => {
    const result = accumulateSince(rates, new Date(2026, 2, 10));
    expect(result).toEqual({ percent: 0, months: 0, lastMonth: null });
  });
});

describe('relatório em PDF (RF-012)', () => {
  const base: ReportData = {
    generatedAt: new Date(2026, 10, 3),
    email: 'investidor@exemplo.com',
    positions: [
      { asset: 'PETR4', category: 'stocks', quantity: 10, totalInvested: 300, avgPrice: 30 },
    ],
    invested: 300,
    distribution: { stocks: 100 },
    history: [
      { date: new Date(2026, 9, 31), label: 'out/26', value: 0 },
      { date: new Date(2026, 10, 3), label: 'nov/26', value: 300 },
    ],
    monthIncome: 5000,
    monthExpense: 3200,
    goals: [],
    profileLabel: 'Moderado',
  };

  it('inclui os totais, as posições e o perfil', () => {
    const html = buildReportHtml(base);
    expect(html).toContain('PETR4');
    expect(html).toContain('Perfil Moderado');
    expect(html).toContain('Nenhuma meta cadastrada.');
    expect(html.replace(/\s/g, ' ')).toContain('R$ 1.800,00'); // saldo do mês
  });

  it('escapa texto digitado pelo usuário', () => {
    const html = buildReportHtml({
      ...base,
      goals: [
        {
          id: 'g1',
          userId: 'u1',
          title: '<img src=x onerror=alert(1)>',
          targetValue: 1000,
          currentValue: 100,
          deadline: null,
          createdAt: new Date(),
        },
      ],
    });
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

describe('indicadores do Banco Central: novas tentativas e cópia salva (RF-008)', () => {
  const AsyncStorage = require('@react-native-async-storage/async-storage');
  const sample = [
    { data: '01/01/2026', valor: '1.0' },
    { data: '01/02/2026', valor: '0.9' },
  ];
  const ok = () => ({ ok: true, status: 200, json: async () => sample }) as unknown as Response;
  const fail = (status: number) => ({ ok: false, status, json: async () => ({}) }) as unknown as Response;

  // Cada teste carrega o módulo de novo, para começar com o cache em memória vazio.
  const loadService = (): typeof import('@/services/benchmarkService') => {
    let mod: any;
    jest.isolateModules(() => {
      mod = require('@/services/benchmarkService');
    });
    return mod;
  };

  const run = async <T,>(promise: Promise<T>): Promise<T> => {
    const settled = promise.then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    await jest.runAllTimersAsync();
    const result: any = await settled;
    if ('error' in result) throw result.error;
    return result.value;
  };

  let fetchMock: jest.Mock;

  beforeEach(async () => {
    jest.useFakeTimers();
    await AsyncStorage.clear();
    fetchMock = jest.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('tenta de novo depois de um 503 e salva a série no aparelho', async () => {
    fetchMock.mockResolvedValueOnce(fail(503)).mockResolvedValue(ok());

    const data = await run(loadService().getBenchmarks());

    expect(data.staleSince).toBeNull();
    expect(data.series.cdi).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(3); // CDI falhou uma vez
    expect(await AsyncStorage.getItem('benchmark:cdi')).not.toBeNull();
  });

  it('não repete a consulta em erro que não é passageiro', async () => {
    fetchMock.mockResolvedValue(fail(404));

    await expect(run(loadService().getBenchmarks())).rejects.toThrow('Banco Central respondeu 404');
    expect(fetchMock).toHaveBeenCalledTimes(2); // uma por indicador
  });

  it('usa a cópia salva, marcada como desatualizada, quando o Banco Central não responde', async () => {
    const savedAt = new Date(2026, 11, 1, 9, 30).getTime();
    const entry = JSON.stringify({
      at: savedAt,
      rates: [{ month: new Date(2026, 0, 1).toISOString(), percent: 1 }],
    });
    await AsyncStorage.setItem('benchmark:cdi', entry);
    await AsyncStorage.setItem('benchmark:ipca', entry);
    fetchMock.mockResolvedValue(fail(503));

    const data = await run(loadService().getBenchmarks());

    expect(fetchMock).toHaveBeenCalledTimes(6); // 3 tentativas por indicador
    expect(data.staleSince).toEqual(new Date(savedAt));
    expect(data.series.ipca[0]).toEqual({ month: new Date(2026, 0, 1), percent: 1 });
  });

  it('mostra o erro quando falha e não há cópia salva', async () => {
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));

    await expect(run(loadService().getBenchmarks())).rejects.toThrow('Network request failed');
  });

  it('dentro do prazo do cache, usa a cópia salva sem consultar a API', async () => {
    const entry = JSON.stringify({
      at: Date.now(),
      rates: [{ month: new Date(2026, 0, 1).toISOString(), percent: 1 }],
    });
    await AsyncStorage.setItem('benchmark:cdi', entry);
    await AsyncStorage.setItem('benchmark:ipca', entry);

    const data = await run(loadService().getBenchmarks());

    expect(fetchMock).not.toHaveBeenCalled();
    expect(data.staleSince).toBeNull();
  });
});

describe('cadastro de meta (RNE-007)', () => {
  const { addGoal } = require('@/services/goalService');

  it('recusa prazo que não é futuro antes de chamar o banco', async () => {
    await expect(
      addGoal({ title: 'Viagem', targetValue: 1000, deadline: new Date(2020, 0, 1) }),
    ).rejects.toThrow('O prazo deve ser uma data futura');
  });

  it('recusa valor-alvo zero', async () => {
    await expect(
      addGoal({ title: 'Viagem', targetValue: 0, deadline: new Date(2100, 0, 1) }),
    ).rejects.toThrow('O valor-alvo deve ser maior que zero');
  });
});
