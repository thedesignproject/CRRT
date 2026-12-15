import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"
import * as React from "react"

import { cn } from "../lib/utils"
import { Spinner } from "./spinner"

/**
 * `intent` says what the button means; `emphasis` says how loudly it says it.
 * Splitting the two is what stops the variant list from becoming a grid of
 * names like `primary-outline-destructive`.
 */
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap transition duration-200 ease-out border border-transparent outline-none focus-visible:border-primary-base focus-visible:shadow-button-primary-focus disabled:pointer-events-none disabled:bg-weak-50 disabled:text-disabled-300 disabled:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      intent: {
        primary: "",
        neutral: "",
        error: "",
      },
      emphasis: {
        filled: "",
        stroke: "border bg-white-0",
        lighter: "border",
        ghost: "border border-transparent",
        // Text-only action: no fill or padding, underline on hover. Keeps the
        // size height so the target stays at least 32px tall.
        link: "border border-transparent underline-offset-4 hover:underline",
      },
      size: {
        // Studio's control scale (24/28/32/36px), shared with Input and SelectTrigger.
        xs: "h-6 gap-1 rounded-8 px-2 text-xs font-medium [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 rounded-8 px-2.5 text-[0.8rem] font-medium [&_svg:not([class*='size-'])]:size-3.5",
        md: "h-8 gap-1.5 rounded-10 px-2.5 text-sm font-medium",
        lg: "h-9 gap-1.5 rounded-10 px-2.5 text-sm font-medium",
      },
      iconOnly: {
        true: "aspect-square px-0",
        false: "",
      },
    },
    compoundVariants: [
      {
        intent: "primary",
        emphasis: "filled",
        class:
          "bg-primary-base text-white-0 shadow-regular-xs hover:bg-primary-dark focus-visible:shadow-button-primary-focus",
      },
      {
        intent: "primary",
        emphasis: "stroke",
        class:
          "border-primary-base text-primary-base shadow-regular-xs hover:bg-primary-alpha-10 focus-visible:shadow-button-primary-focus",
      },
      {
        intent: "primary",
        emphasis: "lighter",
        class:
          "border-transparent bg-primary-alpha-10 text-primary-base hover:bg-primary-alpha-16",
      },
      {
        intent: "primary",
        emphasis: "ghost",
        class: "text-primary-base hover:bg-primary-alpha-10",
      },
      {
        intent: "neutral",
        emphasis: "filled",
        class:
          "bg-strong-950 text-white-0 shadow-regular-xs hover:bg-surface-800",
      },
      {
        intent: "neutral",
        emphasis: "stroke",
        class:
          "border-soft-200 text-sub-600 shadow-regular-xs hover:bg-weak-50 hover:text-strong-950",
      },
      {
        intent: "neutral",
        emphasis: "lighter",
        class:
          "border-transparent bg-weak-50 text-sub-600 hover:bg-white-0 hover:text-strong-950 hover:shadow-regular-xs",
      },
      {
        intent: "neutral",
        emphasis: "ghost",
        class: "text-sub-600 hover:bg-weak-50 hover:text-strong-950",
      },
      {
        intent: "error",
        emphasis: "filled",
        class:
          "bg-error-base text-white-0 shadow-regular-xs hover:bg-error-dark focus-visible:shadow-button-error-focus",
      },
      {
        intent: "error",
        emphasis: "stroke",
        class:
          "border-error-base text-error-base shadow-regular-xs hover:bg-error-lighter",
      },
      {
        intent: "error",
        emphasis: "lighter",
        class:
          "border-transparent bg-error-lighter text-error-base hover:bg-error-light",
      },
      {
        intent: "error",
        emphasis: "ghost",
        class: "text-error-base hover:bg-error-lighter",
      },
      {
        intent: "error",
        class: "focus-visible:border-error-base/40 focus-visible:shadow-button-error-focus",
      },
      {
        emphasis: "link",
        iconOnly: false,
        class: "px-0",
      },
      {
        emphasis: "link",
        class: "disabled:bg-transparent",
      },
      {
        intent: "primary",
        emphasis: "link",
        class: "text-primary-base hover:text-primary-dark",
      },
      {
        intent: "neutral",
        emphasis: "link",
        class: "text-sub-600 hover:text-strong-950",
      },
      {
        intent: "error",
        emphasis: "link",
        class: "text-error-base hover:text-error-dark",
      },
    ],
    defaultVariants: {
      intent: "primary",
      emphasis: "filled",
      size: "md",
      iconOnly: false,
    },
  }
)

type ButtonProps = React.ComponentProps<"button"> & {
  /** Semantic purpose: primary action, neutral action, or destructive/error action. Independent of visual emphasis. Defaults to primary. */
  intent?: VariantProps<typeof buttonVariants>["intent"]
  /** Visual weight: filled, stroke, lighter, ghost, or link (text only, underlined on hover). Does not change the action's semantics; use asChild with an anchor when it navigates. Defaults to filled. */
  emphasis?: VariantProps<typeof buttonVariants>["emphasis"]
  /** Control size: xs (24px), sm (28px), md (32px) or lg (36px). Keep labels and icons readable when choosing a size. Defaults to md. */
  size?: VariantProps<typeof buttonVariants>["size"]
  /** Merge styles and behavior into one child element instead of rendering a button. Use a real anchor with href for navigation; native disabled does not disable an anchor. Defaults to false. */
  asChild?: boolean
  /** Square button for a single icon at the selected size. Always provide aria-label (or aria-labelledby) because there is no visible text. Defaults to false. */
  iconOnly?: boolean
  /** Show a spinner while an operation runs. The button keeps its width and focus, exposes aria-busy and aria-disabled, and ignores activation until loading ends; with asChild the spinner renders inside the child and its onClick and navigation are blocked. Defaults to false. */
  loading?: boolean
}

function preventActivation(event: React.MouseEvent<HTMLElement>) {
  // Runs in the capture phase, before any bubble handler on the same element,
  // including a child onClick merged through asChild (Slot calls the child's
  // handler first). Cancels form submission and anchor navigation too.
  event.preventDefault()
  event.stopPropagation()
}

function LoadingContent({ children }: { children: React.ReactNode }) {
  return (
    <>
      {/* Transparent rather than hidden: the label still sizes the button and names it. */}
      <span data-slot="button-content" className="inline-flex items-center justify-center gap-[inherit] opacity-0">
        {children}
      </span>
      <span data-slot="button-spinner" className="absolute inset-0 flex items-center justify-center">
        <Spinner aria-hidden="true" role={undefined} aria-label={undefined} className="text-current" />
      </span>
    </>
  )
}

/**
 * Trigger an action with native button semantics, or style a navigation link
 * through asChild and one anchor. Choose intent for meaning and emphasis for
 * visual weight. Give icon-only actions an accessible name. Set type="button"
 * for non-submit actions inside forms; native buttons otherwise default to submit.
 *
 * @summary Trigger an action or style a navigation link.
 */
function Button({
  className,
  intent,
  emphasis,
  size,
  asChild = false,
  iconOnly = false,
  loading = false,
  children,
  onClick,
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button"
  let content: React.ReactNode = children
  if (loading) {
    if (!asChild) {
      content = <LoadingContent>{children}</LoadingContent>
    } else if (React.isValidElement<{ children?: React.ReactNode }>(children)) {
      // Slot keeps exactly one child: place the spinner inside that child.
      content = React.cloneElement(
        children,
        undefined,
        <LoadingContent>{children.props.children}</LoadingContent>
      )
    }
  }

  return (
    <Comp
      data-slot="button"
      data-loading={loading || undefined}
      className={cn(
        buttonVariants({ intent, emphasis, size, iconOnly }),
        loading && "relative cursor-progress",
        className
      )}
      {...props}
      // Loading keeps the button focusable (native disabled would drop focus
      // mid-operation) and cancels activation, including form submission,
      // anchor navigation and a child onClick merged through asChild.
      // The capture handler is only attached while loading so Button stays
      // usable from Server Components.
      aria-busy={loading || props["aria-busy"] || undefined}
      aria-disabled={loading || props["aria-disabled"] || undefined}
      onClickCapture={loading ? preventActivation : props.onClickCapture}
      onClick={loading ? undefined : onClick}
    >
      {content}
    </Comp>
  )
}

export { Button, buttonVariants }
