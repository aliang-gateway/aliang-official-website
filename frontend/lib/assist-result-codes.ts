// PS assist 结果码词表:已知结果码映射成本地文案(与 assist.reasons 同款
// 形态),未知码/普通错误文案原样透出,不再把英文码直接弹给管理员。
export const ASSIST_RESULT_CODES = new Set([
  "device_offline",
  "invalid_state",
  "invalid_session_state",
  "session_not_found",
]);

/** 把 PS 返回的 error 字段翻译成管理员可读文案;未知码原样保留。 */
export function describeAssistError(
  translate: (key: string) => string,
  fallback: string,
  raw?: string,
): string {
  const code = (raw ?? "").trim();
  if (code && ASSIST_RESULT_CODES.has(code)) {
    return translate(`errors.${code}`);
  }
  return code || fallback;
}
