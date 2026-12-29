"use client"

import { Popover as PopoverPrimitive } from "radix-ui"
import * as React from "react"

import { cn } from "../lib/utils"

/**
 * Non-modal panel anchored to its trigger for a small amount of interactive content.
 *
 * Use when: a filter, a small form or extra controls should open next to the control that owns them.
 * Don't use for: a list of actions; use `DropdownMenu`. A task that must finish first; use `Dialog`.
 *
 * @summary Anchored non-modal panel for small controls; not action menus (DropdownMenu) or modal tasks (Dialog).
 */
function Popover(props: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />
}

/** Interactive control that opens or toggles the associated content. Preserve its accessible name and the required root context. */
function PopoverTrigger(
  props: React.ComponentProps<typeof PopoverPrimitive.Trigger>
) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

/** The PopoverAnchor part of popover. Use it with the complete source composition and preserve its required parent context. */
function PopoverAnchor(
  props: React.ComponentProps<typeof PopoverPrimitive.Anchor>
) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />
}

/** Content region within the root composition. Keep required providers, labels and related controls from the complete example. */
function PopoverContent({
  className,
  align = "center",
  sideOffset = 6,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          "z-50 w-72 origin-(--radix-popover-content-transform-origin) rounded-12 border border-soft-200 bg-white-0 p-4 text-paragraph-sm text-strong-950 shadow-regular-md outline-none",
          "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 motion-reduce:animate-none",
          className
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  )
}

export { Popover, PopoverAnchor, PopoverContent, PopoverTrigger }
