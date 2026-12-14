import { goalFromRow, isFutureDeadline, startOfDay, type Goal } from '@/models';
import { requireUserId, supabase } from '@/lib/supabase';

/** Porte de lib/services/goal_service.dart. */

export async function getGoals(): Promise<Goal[]> {
  const userId = await requireUserId();

  const { data, error } = await supabase
    .from('goals')
    .select()
    .eq('user_id', userId)
    .order('created_at', { ascending: false });

  if (error) throw error;
  return (data ?? []).map(goalFromRow);
}

export async function addGoal(params: {
  title: string;
  targetValue: number;
  currentValue?: number;
  /** Obrigatório e futuro (RNE-007). */
  deadline: Date;
}): Promise<void> {
  // A tela já valida; repetido aqui para a regra valer em qualquer chamada.
  if (!(params.targetValue > 0)) throw new Error('O valor-alvo deve ser maior que zero');
  if (!isFutureDeadline(params.deadline)) throw new Error('O prazo deve ser uma data futura');

  const userId = await requireUserId();

  const payload: Record<string, any> = {
    user_id: userId,
    name: params.title,
    target: params.targetValue,
    current: params.currentValue ?? 0,
    deadline: startOfDay(params.deadline).toISOString(),
  };

  const { error } = await supabase.from('goals').insert(payload);
  if (error) throw error;
}

export async function updateGoalProgress(id: string, currentValue: number): Promise<void> {
  const { error } = await supabase.from('goals').update({ current: currentValue }).eq('id', id);
  if (error) throw error;
}

export async function deleteGoal(id: string): Promise<void> {
  const { error } = await supabase.from('goals').delete().eq('id', id);
  if (error) throw error;
}
