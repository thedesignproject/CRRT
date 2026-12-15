"use client"

import { cva } from "class-variance-authority"
import { Tabs as TabsPrimitive } from "radix-ui"
import * as React from "react"

import { cn } from "../lib/utils"

type TabsVariant = "segmented" | "underline" | "pill" | "bordered"

/** The list owns the visual variant; triggers read it so each tab stays consistent. */
const TabsVariantContext = React.createContext<TabsVariant>("segmented")

const tabsListVariants = cva(
  "inline-flex w-fit items-center data-[orientation=vertical]:h-fit data-[orientation=vertical]:flex-col data-[orientation=vertical]:items-stretch",
  {
    variants: {
      variant: {
        segmented: "gap-1 rounded-10 border border-soft-200 bg-weak-50 p-1",
        underline:
          "gap-4 border-b border-soft-200 data-[orientation=vertical]:gap-1 data-[orientation=vertical]:border-b-0 data-[orientation=vertical]:border-s",
        pill: "gap-1",
        bordered: "overflow-hidden rounded-10 border border-soft-200 bg-white-0 shadow-regular-xs",
      },
    },
    defaultVariants: { variant: "segmented" },
  }
)

const tabsTriggerVariants = cva(
  [
    "inline-flex items-center justify-center gap-1.5 text-label-sm text-sub-600 transition duration-200 outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-base motion-reduce:transition-none",
    "hover:text-strong-950 data-[orientation=vertical]:justify-start",
    "disabled:pointer-events-none disabled:text-disabled-300",
    "[&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
  ],
  {
    variants: {
      variant: {
        segmented:
          "rounded-8 px-3 py-1.5 data-[state=active]:bg-white-0 data-[state=active]:text-strong-950 data-[state=active]:shadow-regular-xs",
        // The 2px indicator sits on the list border and survives forced colors.
        underline:
          "-mb-px border-b-2 border-transparent px-1 pt-1 pb-2.5 data-[state=active]:border-primary-base data-[state=active]:text-strong-950 data-[orientation=vertical]:mb-0 data-[orientation=vertical]:-ms-px data-[orientation=vertical]:border-b-0 data-[orientation=vertical]:border-s-2 data-[orientation=vertical]:px-3 data-[orientation=vertical]:py-1.5",
        pill:
          "rounded-8 px-3 py-1.5 hover:bg-weak-50 data-[state=active]:bg-soft-200 data-[state=active]:text-strong-950 forced-colors:data-[state=active]:outline-1 forced-colors:data-[state=active]:outline-solid",
        bordered:
          "border-s border-soft-200 px-3.5 py-2 first:border-s-0 hover:bg-weak-50 data-[state=active]:bg-soft-200 data-[state=active]:text-strong-950 focus-visible:-outline-offset-2 data-[orientation=vertical]:border-s-0 data-[orientation=vertical]:border-t data-[orientation=vertical]:first:border-t-0 forced-colors:data-[state=active]:underline",
      },
    },
    defaultVariants: { variant: "segmented" },
  }
)

/**
 * Switch between related panels within a shared interface.
 *
 * Use when: one view has sections the user moves between without leaving the page.
 * Don't use for: page navigation between routes; use links. Filtering a list; use `FilterTabs` from `@crrt/ui/crrt`.
 *
 * @summary Switch panels within one view; not route navigation or list filters (FilterTabs).
 */
function Tabs({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      className={cn("flex flex-col gap-4 data-[orientation=vertical]:flex-row", className)}
      {...props}
    />
  )
}

/** The TabsList part of tabs. Use it with the complete source composition and preserve its required parent context. */
function TabsList({
  className,
  variant = "segmented",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> & {
  /** Visual style shared by every trigger in this list: segmented (contained), underline, pill (filled active tab, no container) or bordered (joined outlined segments). Defaults to segmented. */
  variant?: TabsVariant
}) {
  return (
    <TabsVariantContext.Provider value={variant}>
      <TabsPrimitive.List
        data-slot="tabs-list"
        data-variant={variant}
        className={cn(tabsListVariants({ variant }), className)}
        {...props}
      />
    </TabsVariantContext.Provider>
  )
}

/** Interactive control that opens or toggles the associated content. Preserve its accessible name and the required root context. */
function TabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  const variant = React.useContext(TabsVariantContext)
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(tabsTriggerVariants({ variant }), className)}
      {...props}
    />
  )
}

/** Content region within the root composition. Keep required providers, labels and related controls from the complete example. */
function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn(
        // The panel is focusable (tabIndex=0) when it has no focusable content;
        // keep a visible keyboard indicator, including in forced-colors mode.
        "rounded-8 outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-base",
        "data-[orientation=vertical]:min-w-0 data-[orientation=vertical]:flex-1",
        className
      )}
      {...props}
    />
  )
}

export { Tabs, TabsContent, TabsList, TabsTrigger }
