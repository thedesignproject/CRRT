"use client"

import { CheckIcon, ChevronRightIcon, CircleIcon } from "lucide-react"
import { DropdownMenu as MenuPrimitive } from "radix-ui"
import * as React from "react"

import { cn } from "../lib/utils"
import { useInertBackground } from "../hooks/use-inert-background"

/**
 * Offer a set of actions from an explicit menu trigger.
 *
 * Use when: an item or toolbar has secondary actions (send to, archive, delete); a destructive item uses `intent="error"`.
 * Don't use for: choosing a form value; use `Select`. Searching many commands; use `Command`.
 *
 * @summary Action menu behind a trigger; not form values (Select) or searchable commands (Command).
 */
function DropdownMenu(props: React.ComponentProps<typeof MenuPrimitive.Root>) {
  return <MenuPrimitive.Root data-slot="dropdown-menu" {...props} />
}

/** Interactive control that opens or toggles the associated content. Preserve its accessible name and the required root context. */
function DropdownMenuTrigger(
  props: React.ComponentProps<typeof MenuPrimitive.Trigger>
) {
  return <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />
}

/** Group related parts while preserving the parent component's required composition. */
function DropdownMenuGroup(props: React.ComponentProps<typeof MenuPrimitive.Group>) {
  return <MenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />
}

/** Render overlay content through its portal. Preserve the root context and any consumer-supplied container. */
function DropdownMenuPortal(props: React.ComponentProps<typeof MenuPrimitive.Portal>) {
  return <MenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props} />
}

/** Content region within the root composition. Keep required providers, labels and related controls from the complete example. */
function DropdownMenuContent({
  className,
  sideOffset = 4,
  onKeyDown,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.Content>) {
  useInertBackground()
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Content
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset}
        className={cn(
          "z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-40 overflow-x-hidden overflow-y-auto rounded-12 bg-white-0 ring-1 ring-soft-200 p-1 shadow-regular-md data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 motion-reduce:animate-none",
          className
        )}
        {...props}
        onKeyDown={(event) => {
          onKeyDown?.(event)
          // Keys pressed in an open menu belong to it, not to page-level shortcuts (J/K, arrows).
          event.stopPropagation()
        }}
      />
    </MenuPrimitive.Portal>
  )
}

/** One item within its parent composition. Keep parent context and the value, label or state required by the source API. */
function DropdownMenuItem({
  className,
  inset,
  intent,
  variant,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.Item> & {
  /** Indent the item's content to align it with neighboring items that include icons or selection indicators. */
  inset?: boolean
  /** Semantic purpose, matching Button: neutral (default) or error for a destructive action. Preserve an explicit action label; styling does not implement confirmation. */
  intent?: "neutral" | "error"
  /**
   * Legacy alias of intent: "default" maps to intent="neutral" and "error" to intent="error".
   * @deprecated Use intent instead.
   */
  variant?: "default" | "error"
}) {
  const resolvedIntent = intent ?? (variant === "error" ? "error" : "neutral")
  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-intent={resolvedIntent}
      className={cn(
        "relative flex cursor-default items-center gap-2 rounded-8 px-2 py-1.5 text-paragraph-sm text-strong-950 outline-none select-none data-[highlighted]:bg-weak-50 data-[highlighted]:outline-hidden data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4",
        inset && "ps-8",
        resolvedIntent === "error" &&
          "text-error-base data-[highlighted]:bg-error-lighter [&_svg]:text-error-base",
        className
      )}
      {...props}
    />
  )
}

/** One item within its parent composition. Keep parent context and the value, label or state required by the source API. */
function DropdownMenuCheckboxItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.CheckboxItem>) {
  return (
    <MenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={cn("relative flex cursor-default items-center gap-2 rounded-8 px-2 py-1.5 text-paragraph-sm text-strong-950 outline-none select-none data-[highlighted]:bg-weak-50 data-[highlighted]:outline-hidden data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4", "ps-8", className)}
      {...props}
    >
      <span className="absolute start-2 flex size-4 items-center justify-center">
        <MenuPrimitive.ItemIndicator>
          <CheckIcon className="size-4 text-primary-base" />
        </MenuPrimitive.ItemIndicator>
      </span>
      {children}
    </MenuPrimitive.CheckboxItem>
  )
}

/** One item within its parent composition. Keep parent context and the value, label or state required by the source API. */
function DropdownMenuRadioItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.RadioItem>) {
  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={cn("relative flex cursor-default items-center gap-2 rounded-8 px-2 py-1.5 text-paragraph-sm text-strong-950 outline-none select-none data-[highlighted]:bg-weak-50 data-[highlighted]:outline-hidden data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4", "ps-8", className)}
      {...props}
    >
      <span className="absolute start-2 flex size-4 items-center justify-center">
        <MenuPrimitive.ItemIndicator>
          <CircleIcon className="size-2 fill-primary-base text-primary-base" />
        </MenuPrimitive.ItemIndicator>
      </span>
      {children}
    </MenuPrimitive.RadioItem>
  )
}

/** Group related parts while preserving the parent component's required composition. */
function DropdownMenuRadioGroup(
  props: React.ComponentProps<typeof MenuPrimitive.RadioGroup>
) {
  return <MenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />
}

/** The DropdownMenuLabel part of dropdown-menu. Use it with the complete source composition and preserve its required parent context. */
function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.Label> & {
  /** Indent the item's content to align it with neighboring items that include icons or selection indicators. */
  inset?: boolean }) {
  return (
    <MenuPrimitive.Label
      data-slot="dropdown-menu-label"
      className={cn(
        "px-2 py-1 text-xs font-medium text-soft-400",
        inset && "ps-8",
        className
      )}
      {...props}
    />
  )
}

/** Visual or semantic separation between adjacent items. It is not an operable item. */
function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.Separator>) {
  return (
    <MenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("-mx-1 my-1 h-px bg-soft-200", className)}
      {...props}
    />
  )
}

/** The DropdownMenuShortcut part of dropdown-menu. Use it with the complete source composition and preserve its required parent context. */
function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn("ms-auto font-mono text-label-xs text-soft-400", className)}
      {...props}
    />
  )
}

/** The DropdownMenuSub part of dropdown-menu. Use it with the complete source composition and preserve its required parent context. */
function DropdownMenuSub(props: React.ComponentProps<typeof MenuPrimitive.Sub>) {
  return <MenuPrimitive.Sub data-slot="dropdown-menu-sub" {...props} />
}

/** Interactive control that opens or toggles the associated content. Preserve its accessible name and the required root context. */
function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.SubTrigger> & {
  /** Indent the item's content to align it with neighboring items that include icons or selection indicators. */
  inset?: boolean }) {
  return (
    <MenuPrimitive.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      className={cn(
        "relative flex cursor-default items-center gap-2 rounded-8 px-2 py-1.5 text-paragraph-sm text-strong-950 outline-none select-none data-[highlighted]:bg-weak-50 data-[highlighted]:outline-hidden data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4",
        "data-[state=open]:bg-weak-50",
        inset && "ps-8",
        className
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ms-auto size-4 rtl:rotate-180" />
    </MenuPrimitive.SubTrigger>
  )
}

/** Content region within the root composition. Keep required providers, labels and related controls from the complete example. */
function DropdownMenuSubContent({
  className,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.SubContent>) {
  return (
    <MenuPrimitive.SubContent
      data-slot="dropdown-menu-sub-content"
      className={cn("z-50 min-w-32 overflow-hidden rounded-12 bg-white-0 p-1 ring-1 ring-soft-200 shadow-regular-md data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 motion-reduce:animate-none", className)}
      {...props}
    />
  )
}

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
}
