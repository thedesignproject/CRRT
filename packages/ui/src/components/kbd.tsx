import * as React from "react"

import { cn } from "../lib/utils"

/**
 * Display the notation of a keyboard shortcut.
 *
 * Use when: showing a key or shortcut next to an action, in a tooltip or a menu. Group combos with `KbdGroup`.
 * Don't use for: a status or count; use `StatusChip` from `@crrt/ui/crrt`.
 *
 * @summary Keycap for a keyboard shortcut; group combos with KbdGroup.
 */
function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        // Studio's keycap: borderless, sans, 12px; inverts inside a tooltip.
        "pointer-events-none inline-flex h-5 w-fit min-w-5 items-center justify-center gap-1 rounded-6 bg-weak-50 px-1 font-sans text-xs font-medium text-sub-600 select-none in-data-[slot=tooltip-content]:bg-white-0/20 in-data-[slot=tooltip-content]:text-white-0",
        className
      )}
      {...props}
    />
  )
}

/** Group related parts while preserving the parent component's required composition. */
function KbdGroup({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="kbd-group"
      className={cn("inline-flex items-center gap-1", className)}
      {...props}
    />
  )
}

export { Kbd, KbdGroup }
