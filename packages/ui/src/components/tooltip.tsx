"use client"

import { Tooltip as TooltipPrimitive } from "radix-ui"
import * as React from "react"

import { cn } from "../lib/utils"

const TooltipProviderContext = React.createContext(false)

/** The TooltipProvider part of tooltip. Use it with the complete source composition and preserve its required parent context. */
function TooltipProvider({
  delayDuration = 200,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipProviderContext.Provider value={true}>
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
    </TooltipProviderContext.Provider>
  )
}

/**
 * Short hint shown on hover or focus of its trigger, such as a label or keyboard shortcut.
 *
 * Use when: naming an icon-only control or showing its shortcut (`<Kbd>`).
 * Don't use for: anything the user must read or click; use `Popover` or visible text.
 *
 * @summary Hover/focus hint for a control or its shortcut; not interactive content (Popover).
 */
function Tooltip(props: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const hasProvider = React.useContext(TooltipProviderContext)
  const root = <TooltipPrimitive.Root data-slot="tooltip" {...props} />
  return hasProvider ? root : <TooltipProvider>{root}</TooltipProvider>
}

/** Interactive control that opens or toggles the associated content. Preserve its accessible name and the required root context. */
function TooltipTrigger(
  props: React.ComponentProps<typeof TooltipPrimitive.Trigger>
) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

/** Content region within the root composition. Keep required providers, labels and related controls from the complete example. */
function TooltipContent({
  className,
  sideOffset = 6,
  arrow = true,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content> & {
  /** Show the pointer arrow toward the trigger. Turn it off for tooltips that sit close to their trigger or in dense layouts. Defaults to true. */
  arrow?: boolean
}) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "z-50 w-fit origin-(--radix-tooltip-content-transform-origin) rounded-8 bg-strong-950 px-2 py-1 text-label-xs text-white-0 shadow-regular-sm",
          "data-[state=delayed-open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 motion-reduce:animate-none",
          className
        )}
        {...props}
      >
        {children}
        {arrow && (
          <TooltipPrimitive.Arrow aria-hidden className="z-50 size-2.5 translate-y-[calc(-50%_-_1px)] rotate-45 rounded-[2px] fill-strong-950" />
        )}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger }
