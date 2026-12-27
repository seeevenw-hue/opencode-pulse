export const RULE_VERSION = "3";

export function normalizeError(type, message = "") {
  const rawType = type || "unknown";
  const text = String(message || "");
  let symptom = rawType;
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(text)) symptom = "dns-resolution";
  else if (/ECONNRESET|ECONNREFUSED|socket hang up|connection was closed/i.test(text)) symptom = "transport";
  else if (/timeout|timed out/i.test(text)) symptom = "timeout";
  else if (rawType === "provider.invalid-output" || /finish_reason/i.test(text)) symptom = "invalid-output";
  else if (/status_code=500|response\.failed/i.test(text)) symptom = "http-5xx";
  return { rawType, symptom, responsibility: "unknown" };
}

export function createFinding({ id, evidence = [], source = [], ...rest }) {
  return {
    ...rest,
    id,
    ruleVersion: RULE_VERSION,
    evidence,
    source,
    responsibility: "unknown",
  };
}

export function createRecommendation({ id, evidence = [], source = [], ...rest }) {
  return {
    ...rest,
    id,
    ruleVersion: RULE_VERSION,
    evidence,
    source,
    trigger: evidence.length > 0,
    hypothesis: rest.hypothesis || rest.verification || "需按来源样本验证；当前记录不构成质量或根因结论。",
    confidence: rest.confidence || "低：仅描述窗口内观察，不代表质量结论",
  };
}
