import { describe, it, expect } from "vitest";

import { ASSIST_RESULT_CODES, describeAssistError } from "../assist-result-codes";

describe("describeAssistError 的结果码映射", () => {
  const translate = (key: string) => `译:${key}`;

  it("已知结果码翻译成本地文案", () => {
    expect(describeAssistError(translate, "兜底", "device_offline")).toBe("译:errors.device_offline");
    expect(describeAssistError(translate, "兜底", " invalid_state ")).toBe("译:errors.invalid_state");
    expect(describeAssistError(translate, "兜底", "session_not_found")).toBe("译:errors.session_not_found");
    expect(describeAssistError(translate, "兜底", "invalid_session_state")).toBe("译:errors.invalid_session_state");
  });

  it("未知结果码原样透出,不硬造翻译", () => {
    expect(describeAssistError(translate, "兜底", "rate_limited")).toBe("rate_limited");
  });

  it("空码回退到调用方默认文案", () => {
    expect(describeAssistError(translate, "兜底", undefined)).toBe("兜底");
    expect(describeAssistError(translate, "兜底", "  ")).toBe("兜底");
  });

  it("词表与 PS 契约一一对应", () => {
    expect([...ASSIST_RESULT_CODES].sort()).toEqual(
      ["device_offline", "invalid_session_state", "invalid_state", "session_not_found"].sort(),
    );
  });
});
