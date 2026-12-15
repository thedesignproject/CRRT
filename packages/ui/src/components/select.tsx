"use client"

import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react"
import { Select as SelectPrimitive } from "radix-ui"
import * as React from "react"

import { cn } from "../lib/utils"

/**
 * Pick one value from a short fixed list.
 *
 * Use when: a form field or filter takes one of a few known values (a status, a role).
 * Don't use for: actions; use `DropdownMenu`. Searchable or long lists; use `Command`.
 *
 * @summary Pick one value from a short list; not actions (DropdownMenu) or searchable lists (Command).
 */
function Select(props: React.ComponentProps<typeof SelectPrimitive.Root>) {
  return <SelectPrimitive.Root data-slot="select" {...props} />
}

/** Group related parts while preserving the parent component's required composition. */
function SelectGroup(props: React.ComponentProps<typeof SelectPrimitive.Group>) {
  return <SelectPrimitive.Group data-slot="select-group" {...props} />
}

/** The SelectValue part of select. Use it with the complete source composition and preserve its required parent context. */
function SelectValue(props: React.ComponentProps<typeof SelectPrimitive.Value>) {
  return <SelectPrimitive.Value data-slot="select-value" {...props} />
}

const TRIGGER_SIZES = {
  // Studio's control scale, shared with Button and Input.
  sm: "h-7 rounded-8 px-2 text-sm",
  md: "h-8 rounded-10 px-2.5 text-base md:text-sm",
  lg: "h-9 rounded-10 px-2.5 text-sm",
}

/**
 * Interactive control that opens or toggles the associated content. Preserve its accessible name and the required root context.
 * Leading content placed inside a SelectItem (an icon, avatar or status dot) is repeated in the trigger next to the value.
 */
function SelectTrigger({
  className,
  children,
  size = "md",
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger> & {
  /** Control height and text size: sm (28px), md (32px) or lg (36px), matching Input. Defaults to md. */
  size?: keyof typeof TRIGGER_SIZES
}) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        "flex w-full items-center justify-between gap-2 border border-soft-200 bg-white-0 text-strong-950 shadow-regular-xs transition duration-200 outline-none focus-visible:outline-hidden",
        TRIGGER_SIZES[size],
        "*:data-[slot=select-value]:flex *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-2 *:data-[slot=select-value]:truncate",
        "data-[placeholder]:text-soft-400",
        "hover:border-sub-300",
        "focus-visible:border-primary-base focus-visible:shadow-button-primary-focus",
        "disabled:pointer-events-none disabled:border-transparent disabled:bg-weak-50 disabled:text-disabled-300",
        "aria-invalid:border-error-base",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:text-soft-400 [&_svg:not([class*=size-])]:size-4",
        className
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDownIcon />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  )
}

/** The SelectScrollUpButton part of select. Use it with the complete source composition and preserve its required parent context. */
function SelectScrollUpButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpButton>) {
  return (
    <SelectPrimitive.ScrollUpButton
      data-slot="select-scroll-up-button"
      className={cn("flex items-center justify-center py-1 text-soft-400", className)}
      {...props}
    >
      <ChevronUpIcon className="size-4" />
    </SelectPrimitive.ScrollUpButton>
  )
}

/** The SelectScrollDownButton part of select. Use it with the complete source composition and preserve its required parent context. */
function SelectScrollDownButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownButton>) {
  return (
    <SelectPrimitive.ScrollDownButton
      data-slot="select-scroll-down-button"
      className={cn("flex items-center justify-center py-1 text-soft-400", className)}
      {...props}
    >
      <ChevronDownIcon className="size-4" />
    </SelectPrimitive.ScrollDownButton>
  )
}

/** Content region within the root composition. Keep required providers, labels and related controls from the complete example. */
function SelectContent({
  className,
  children,
  position = "popper",
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-slot="select-content"
        position={position}
        className={cn(
          "relative z-50 max-h-(--radix-select-content-available-height) min-w-32 origin-(--radix-select-content-transform-origin) overflow-hidden rounded-12 border border-soft-200 bg-white-0 p-1 shadow-regular-md",
          "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 motion-reduce:animate-none",
          position === "popper" &&
            "data-[side=bottom]:translate-y-1 data-[side=top]:-translate-y-1",
          className
        )}
        {...props}
      >
        <SelectScrollUpButton />
        <SelectPrimitive.Viewport
          className={cn(
            position === "popper" &&
              "w-full min-w-(--radix-select-trigger-width) scroll-my-1"
          )}
        >
          {children}
        </SelectPrimitive.Viewport>
        <SelectScrollDownButton />
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  )
}

/** The SelectLabel part of select. Use it with the complete source composition and preserve its required parent context. */
function SelectLabel({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Label>) {
  return (
    <SelectPrimitive.Label
      data-slot="select-label"
      className={cn("px-2 py-1.5 text-subheading-xs text-soft-400", className)}
      {...props}
    />
  )
}

/** One item within its parent composition. Keep parent context and the value, label or state required by the source API. */
function SelectItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "relative flex w-full cursor-default items-center gap-2 rounded-8 py-1.5 pe-8 ps-2 text-paragraph-sm text-strong-950 outline-none select-none",
        "[&>span:first-child]:flex [&>span:first-child]:min-w-0 [&>span:first-child]:items-center [&>span:first-child]:gap-2 [&_svg:not([class*=size-])]:size-5 [&_svg]:shrink-0",
        "data-[highlighted]:bg-weak-50 data-[highlighted]:outline-hidden",
        "data-[disabled]:pointer-events-none data-[disabled]:text-disabled-300",
        className
      )}
      {...props}
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <span className="absolute end-2 flex size-4 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <CheckIcon className="size-4 text-primary-base" />
        </SelectPrimitive.ItemIndicator>
      </span>
    </SelectPrimitive.Item>
  )
}

/** Visual or semantic separation between adjacent items. It is not an operable item. */
function SelectSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Separator>) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn("-mx-1 my-1 h-px bg-soft-200", className)}
      {...props}
    />
  )
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
}
