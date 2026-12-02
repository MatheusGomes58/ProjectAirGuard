// Regras das cenas (Webhook, Notificação, Alerta de Emergência).
// O valor avaliado é o AQI do dispositivo (escala UBA, 1 a 5).

export const ACTION = {
  WEBHOOK: 'Webhook',
  NOTIFICATION: 'Notificação',
  ALERT: 'Alerta',
};

export const RULE_ACTIONS = [ACTION.WEBHOOK, ACTION.NOTIFICATION, ACTION.ALERT];

export const OPERATORS = {
  GTE: '>=',
  LTE: '<=',
};

export const AQI_LEVELS = [1, 2, 3, 4, 5];

export function isRuleAction(action) {
  return RULE_ACTIONS.includes(action);
}

export function isTriggered(value, operator, threshold) {
  if (value == null || threshold == null) return false;
  const v = Number(value);
  const th = Number(threshold);
  if (Number.isNaN(v) || Number.isNaN(th)) return false;
  if (operator === OPERATORS.GTE) return v >= th;
  if (operator === OPERATORS.LTE) return v <= th;
  return false;
}
