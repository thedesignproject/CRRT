import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

import { useInertBackground } from "./use-inert-background";

function Modal() {
  useInertBackground();
  return null;
}

afterEach(cleanup);

describe("useInertBackground", () => {
  it("makes Radix-hidden background inert while any modal is open, then restores it", async () => {
    const hidden = document.createElement("main");
    hidden.setAttribute("aria-hidden", "true");
    hidden.setAttribute("data-aria-hidden", "true");
    const ownInert = document.createElement("aside");
    ownInert.inert = true;
    document.body.append(hidden, ownInert);

    const first = render(<Modal />);
    const second = render(<Modal />);
    expect(hidden.inert).toBe(true);

    // A later mutation re-syncs without losing the remembered state.
    ownInert.setAttribute("aria-hidden", "true");
    ownInert.setAttribute("data-aria-hidden", "true");
    await waitFor(() => expect(ownInert.inert).toBe(true));

    // Radix un-hides it while a modal is still open.
    hidden.removeAttribute("aria-hidden");
    await waitFor(() => expect(hidden.inert).toBe(false));

    first.unmount();
    expect(ownInert.inert).toBe(true);
    second.unmount();
    // Consumer-owned inert stays as it was.
    expect(ownInert.inert).toBe(true);
    hidden.remove();
    ownInert.remove();
  });
});
