import { expect } from "chai";
import {
  isOperationCancelledError,
  OperationCancelledError,
  toOperationCancelledError,
} from "./OperationCancelledError.js";

describe("OperationCancelledError", () => {
  it("recognizes wrapped cancellation errors through nested causes", () => {
    const error = new Error("outer wrapper", {
      cause: new Error("provider wrapper", {
        cause: new OperationCancelledError("run_cancel_requested"),
      }),
    });

    expect(isOperationCancelledError(error)).to.equal(true);
    expect(toOperationCancelledError(error).message).to.equal("run_cancel_requested");
  });

  it("recognizes cancellation from wrapped message text", () => {
    const error = new Error(
      "Error sending chat response: OperationCancelledError: run_cancel_requested",
    );

    expect(isOperationCancelledError(error)).to.equal(true);
  });
});