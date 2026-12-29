"use client"

import { Command as CommandPrimitive } from "cmdk"
import { SearchIcon } from "lucide-react"
import * as React from "react"

import { cn } from "../lib/utils"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./dialog"

/**
 * Searchable list of commands or options, filtered as the user types; `CommandDialog` opens it as a palette.
 *
 * Use when: the user searches many commands or records by name (a command palette, a long picker).
 * Don't use for: a short fixed list of values; use `Select`. A few actions on one item; use `DropdownMenu`.
 *
 * @summary Searchable command list or palette; not short value lists (Select) or item actions (DropdownMenu).
 */
function Command({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive>) {
  return (
    <CommandPrimitive
      data-slot="command"
      className={cn(
        "flex size-full flex-col overflow-hidden rounded-12 bg-white-0 text-strong-950",
        className
      )}
      {...props}
    />
  )
}

/** The CommandDialog part of command. Use it with the complete source composition and preserve its required parent context. */
function CommandDialog({
  title = "Command palette",
  description = "Search for a command to run.",
  children,
  ...props
}: React.ComponentProps<typeof Dialog> & {
  /** Accessible dialog title rendered through DialogTitle. Describe the operation opened by the trigger. */
  title?: string
  /** Accessible dialog description explaining the available interaction, without replacing its title. */
  description?: string
}) {
  return (
    <Dialog {...props}>
      <DialogContent className="overflow-hidden p-0" showCloseButton={false}>
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">{description}</DialogDescription>
        <Command label={title} className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:text-subheading-xs [&_[cmdk-group-heading]]:text-soft-400 [&_[cmdk-input-wrapper]]:h-12">
          {children}
        </Command>
      </DialogContent>
    </Dialog>
  )
}

/** The CommandInput part of command. Use it with the complete source composition and preserve its required parent context. */
function CommandInput({
  className,
  ref,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Input>) {
  const inputRef = React.useRef<HTMLInputElement | null>(null)

  // cmdk marks the initial option as selected but leaves aria-activedescendant
  // empty until the value first changes, so the active option is not announced
  // when the list opens. Keep the attribute on the selected option, and remove
  // it when filtering leaves none, so it never points at a missing element.
  React.useLayoutEffect(() => {
    const input = inputRef.current
    const root = input?.closest("[cmdk-root]")
    /* v8 ignore next -- cmdk renders the input inside its root, so both exist */
    if (!input || !root) return
    const sync = () => {
      const id = root.querySelector<HTMLElement>('[cmdk-item][aria-selected="true"]')?.id
      if (id) {
        if (input.getAttribute("aria-activedescendant") !== id) input.setAttribute("aria-activedescendant", id)
      } else if (input.hasAttribute("aria-activedescendant")) {
        input.removeAttribute("aria-activedescendant")
      }
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-selected"] })
    return () => observer.disconnect()
  }, [])

  const setRef = React.useCallback(
    (node: HTMLInputElement | null) => {
      inputRef.current = node
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
    },
    [ref]
  )

  return (
    <div
      data-slot="command-input-wrapper"
      className="flex h-11 items-center gap-2 border-b border-soft-200 px-3 focus-within:outline-solid focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary-base"
      cmdk-input-wrapper=""
    >
      <SearchIcon className="size-4 shrink-0 text-soft-400" />
      <CommandPrimitive.Input
        ref={setRef}
        data-slot="command-input"
        className={cn(
          "flex h-full w-full bg-transparent py-3 text-paragraph-sm text-strong-950 outline-none placeholder:text-soft-400 disabled:pointer-events-none",
          className
        )}
        {...props}
      />
    </div>
  )
}

/** The CommandList part of command. Use it with the complete source composition and preserve its required parent context. */
function CommandList({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.List>) {
  return (
    <CommandPrimitive.List
      data-slot="command-list"
      className={cn("max-h-80 scroll-py-1 overflow-x-hidden overflow-y-auto p-1", className)}
      {...props}
    />
  )
}

/** The CommandEmpty part of command. Use it with the complete source composition and preserve its required parent context. */
function CommandEmpty({ children, ...props }: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return (
    <CommandPrimitive.Empty
      data-slot="command-empty"
      className="py-6 text-center text-paragraph-sm text-sub-600"
      {...props}
    >
      <div role="option" aria-selected="false" aria-disabled="true">{children}</div>
    </CommandPrimitive.Empty>
  )
}

/** Group related parts while preserving the parent component's required composition. */
function CommandGroup({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        "overflow-hidden text-strong-950 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-subheading-xs [&_[cmdk-group-heading]]:text-soft-400",
        className
      )}
      {...props}
    />
  )
}

/** Visual or semantic separation between adjacent items. It is not an operable item. */
function CommandSeparator({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Separator>) {
  return (
    <CommandPrimitive.Separator
      data-slot="command-separator"
      aria-hidden="true"
      className={cn("-mx-1 my-1 h-px bg-soft-200", className)}
      {...props}
    />
  )
}

/** One item within its parent composition. Keep parent context and the value, label or state required by the source API. */
function CommandItem({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        "relative flex cursor-default items-center gap-2 rounded-8 px-2 py-1.5 text-paragraph-sm text-strong-950 outline-none select-none",
        "data-[selected=true]:bg-weak-50 data-[selected=true]:outline-hidden",
        "data-[disabled=true]:pointer-events-none data-[disabled=true]:text-disabled-300",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:text-soft-400 [&_svg:not([class*=size-])]:size-4",
        className
      )}
      {...props}
    />
  )
}

/** The CommandShortcut part of command. Use it with the complete source composition and preserve its required parent context. */
function CommandShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="command-shortcut"
      className={cn("ms-auto font-mono text-label-xs text-soft-400", className)}
      {...props}
    />
  )
}

export {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
}
