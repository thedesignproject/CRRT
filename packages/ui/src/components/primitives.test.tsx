import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as React from "react";

import { cn } from "../lib/utils";
import { Button, buttonVariants } from "./button";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "./command";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./dialog";
import {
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
} from "./dropdown-menu";
import { Input } from "./input";
import { Kbd, KbdGroup } from "./kbd";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "./popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "./select";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from "./sheet";
import { Spinner } from "./spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip";

beforeAll(() => {
  // Radix and cmdk measure and scroll; happy-dom has neither.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});

afterEach(cleanup);

describe("cn", () => {
  it("keeps TDPXL typography next to a text color", () => {
    expect(cn("text-paragraph-sm text-strong-950", "text-sub-600")).toBe("text-paragraph-sm text-sub-600");
  });
});

describe("Button", () => {
  it("renders Studio's md control by default", () => {
    render(<Button className="extra">Save</Button>);
    const button = screen.getByRole("button", { name: "Save" });
    expect(button.dataset.slot).toBe("button");
    expect(button.className).toContain("h-8");
    expect(button.className).toContain("bg-primary-base");
    expect(button.className).toContain("extra");
    expect(button.getAttribute("aria-busy")).toBeNull();
  });

  it.each([
    ["xs", "h-6"],
    ["sm", "h-7"],
    ["md", "h-8"],
    ["lg", "h-9"],
  ] as const)("sizes %s to %s", (size, height) => {
    expect(buttonVariants({ size })).toContain(height);
  });

  it("gives error intents the destructive focus ring and links no padding", () => {
    expect(buttonVariants({ intent: "error", emphasis: "lighter" })).toContain("focus-visible:shadow-button-error-focus");
    expect(buttonVariants({ emphasis: "link" })).toContain("px-0");
    expect(buttonVariants({ iconOnly: true })).toContain("aspect-square");
  });

  it("blocks activation while loading", () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        Save
      </Button>
    );
    const button = screen.getByRole("button", { name: "Save" });
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.querySelector("[data-slot=button-spinner]")).not.toBeNull();
  });

  it("puts the spinner inside an asChild link while loading", () => {
    render(
      <Button asChild loading>
        <a href="#next">Next</a>
      </Button>
    );
    const link = screen.getByRole("link", { name: "Next" });
    expect(link.querySelector("[data-slot=button-spinner]")).not.toBeNull();
    expect(link.dataset.loading).toBe("true");
  });

  it("leaves a non-element asChild child to Slot while loading", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      render(
        <Button asChild loading>
          {"text"}
        </Button>
      )
    ).toThrow(/Slot failed/);
    vi.restoreAllMocks();
  });
});

describe("Input", () => {
  it("forwards type and className at the default size", () => {
    render(<Input type="email" aria-label="Email" className="extra" />);
    const input = screen.getByRole("textbox", { name: "Email" });
    expect(input.getAttribute("type")).toBe("email");
    expect(input.dataset.size).toBe("md");
    expect(input.className).toContain("extra");
  });

  it("takes Studio's small size", () => {
    render(<Input size="sm" aria-label="Name" />);
    const input = screen.getByRole("textbox", { name: "Name" });
    expect(input.dataset.size).toBe("sm");
    expect(input.className).toContain("h-7");
  });
});

describe("Kbd and Spinner", () => {
  it("renders single keys and groups", () => {
    render(
      <KbdGroup className="group-extra">
        <Kbd className="key-extra">⌘</Kbd>
        <Kbd>K</Kbd>
      </KbdGroup>
    );
    expect(screen.getByText("⌘").className).toContain("key-extra");
    expect(screen.getByText("⌘").parentElement?.className).toContain("group-extra");
  });

  it("announces loading", () => {
    render(<Spinner />);
    expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
  });
});

describe("DropdownMenu", () => {
  it("renders every part with intents, inset and the Studio offset", () => {
    render(
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent className="content-extra" align="end">
          <DropdownMenuGroup>
            <DropdownMenuLabel inset>Send to</DropdownMenuLabel>
            <DropdownMenuItem inset>
              GitHub <DropdownMenuShortcut>⌘G</DropdownMenuShortcut>
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem checked>Pinned</DropdownMenuCheckboxItem>
          <DropdownMenuRadioGroup value="a">
            <DropdownMenuRadioItem value="a">A</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSub open>
            <DropdownMenuSubTrigger inset>Move</DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent>
                <DropdownMenuItem>Inbox</DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
          <DropdownMenuItem variant="error">Archive</DropdownMenuItem>
          <DropdownMenuItem intent="error">Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
    const menu = document.querySelector<HTMLElement>("[data-slot=dropdown-menu-content]")!;
    expect(menu.className).toContain("content-extra");
    expect(screen.getByText("Send to").className).toContain("ps-8");
    expect(screen.getByRole("menuitem", { name: /GitHub/ }).dataset.intent).toBe("neutral");
    expect(screen.getByRole("menuitem", { name: "Archive" }).dataset.intent).toBe("error");
    expect(screen.getByRole("menuitem", { name: "Delete" }).className).toContain("text-error-base");
    expect(screen.getByRole("menuitemcheckbox", { name: "Pinned" })).toBeTruthy();
    expect(screen.getByRole("menuitemradio", { name: "A" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Inbox" })).toBeTruthy();
  });

  it("keeps keys inside the open menu from reaching page shortcuts", () => {
    const pageKeys = vi.fn();
    const onKeyDown = vi.fn();
    render(
      <div onKeyDown={pageKeys}>
        <DropdownMenu defaultOpen>
          <DropdownMenuTrigger>More</DropdownMenuTrigger>
          <DropdownMenuContent onKeyDown={onKeyDown}>
            <DropdownMenuItem>Copy</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Copy" }), { key: "j" });
    expect(onKeyDown).toHaveBeenCalledOnce();
    expect(pageKeys).not.toHaveBeenCalled();
  });

  it("works without a consumer key handler", () => {
    render(
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Copy</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Copy" }), { key: "ArrowDown" });
    expect(screen.getByRole("menu")).toBeTruthy();
  });
});

describe("Dialog and Sheet", () => {
  it("renders the dialog with Studio's scrim and a named close button", () => {
    render(
      <Dialog defaultOpen>
        <DialogTrigger>Open</DialogTrigger>
        <DialogContent closeLabel="Dismiss">
          <DialogHeader>
            <DialogTitle>Rename</DialogTitle>
            <DialogDescription>Pick a name.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose>Cancel</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
    expect(screen.getByRole("dialog", { name: "Rename" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expect(document.querySelector("[data-slot=dialog-overlay]")?.className).toContain("bg-black/60");
  });

  it("can drop the dialog's close button", () => {
    render(
      <Dialog defaultOpen>
        <DialogContent showCloseButton={false}>
          <DialogTitle>Plain</DialogTitle>
          <DialogDescription>No close.</DialogDescription>
        </DialogContent>
      </Dialog>
    );
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  });

  it.each(["right", "left", "top", "bottom"] as const)("opens a %s sheet", (side) => {
    render(
      <Sheet defaultOpen>
        <SheetTrigger>Open</SheetTrigger>
        <SheetContent side={side}>
          <SheetHeader>
            <SheetTitle>Filters</SheetTitle>
            <SheetDescription>Narrow the list.</SheetDescription>
          </SheetHeader>
          <SheetFooter>
            <SheetClose>Done</SheetClose>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    );
    expect(screen.getByRole("dialog", { name: "Filters" }).className).toContain(`slide-in-from-${side}`);
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  });

  it("can drop the sheet's close button", () => {
    render(
      <Sheet defaultOpen>
        <SheetContent showCloseButton={false}>
          <SheetTitle>Plain</SheetTitle>
          <SheetDescription>No close.</SheetDescription>
        </SheetContent>
      </Sheet>
    );
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  });
});

describe("Select", () => {
  it.each([
    ["sm", "h-7"],
    ["md", "h-8"],
    ["lg", "h-9"],
  ] as const)("sizes the %s trigger to %s", (size, height) => {
    render(
      <Select>
        <SelectTrigger size={size} aria-label="Status">
          <SelectValue placeholder="Pick" />
        </SelectTrigger>
      </Select>
    );
    expect(screen.getByRole("combobox", { name: "Status" }).className).toContain(height);
  });

  it.each(["popper", "item-aligned"] as const)("opens %s content with groups and items", (position) => {
    render(
      <Select defaultOpen defaultValue="open">
        <SelectTrigger aria-label="Status">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position={position}>
          <SelectGroup>
            <SelectLabel>Status</SelectLabel>
            <SelectItem value="open">Open</SelectItem>
          </SelectGroup>
          <SelectSeparator />
          <SelectItem value="fixed">Fixed</SelectItem>
        </SelectContent>
      </Select>
    );
    const content = document.querySelector<HTMLElement>("[data-slot=select-content]")!;
    expect(content.className.includes("data-[side=bottom]:translate-y-1")).toBe(position === "popper");
    expect(screen.getByRole("option", { name: "Fixed" })).toBeTruthy();
  });
});

describe("Tabs", () => {
  it("shares the list variant with its triggers", () => {
    render(
      <Tabs defaultValue="a" orientation="vertical">
        <TabsList variant="underline">
          <TabsTrigger value="a">A</TabsTrigger>
          <TabsTrigger value="b">B</TabsTrigger>
        </TabsList>
        <TabsContent value="a">Panel A</TabsContent>
      </Tabs>
    );
    expect(screen.getByRole("tablist").dataset.variant).toBe("underline");
    expect(screen.getByRole("tab", { name: "A" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").textContent).toBe("Panel A");
  });

  it("defaults to segmented", () => {
    render(
      <Tabs defaultValue="a">
        <TabsList>
          <TabsTrigger value="a">A</TabsTrigger>
        </TabsList>
      </Tabs>
    );
    expect(screen.getByRole("tablist").dataset.variant).toBe("segmented");
  });
});

describe("Tooltip and Popover", () => {
  it("brings its own provider and an arrow", () => {
    render(
      <Tooltip defaultOpen>
        <TooltipTrigger>Help</TooltipTrigger>
        <TooltipContent>
          Press <Kbd>?</Kbd>
        </TooltipContent>
      </Tooltip>
    );
    expect(document.querySelector("[data-slot=tooltip-content]")).not.toBeNull();
    expect(document.querySelector("[data-slot=tooltip-content] svg")).not.toBeNull();
  });

  it("reuses an outer provider and can drop the arrow", () => {
    render(
      <TooltipProvider>
        <Tooltip defaultOpen>
          <TooltipTrigger>Help</TooltipTrigger>
          <TooltipContent arrow={false}>Tip</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
    expect(document.querySelector("[data-slot=tooltip-content]")).not.toBeNull();
    expect(document.querySelector("[data-slot=tooltip-content] svg")).toBeNull();
  });

  it("opens a popover", () => {
    render(
      <Popover defaultOpen>
        <PopoverAnchor />
        <PopoverTrigger>Filters</PopoverTrigger>
        <PopoverContent>Body</PopoverContent>
      </Popover>
    );
    expect(screen.getByRole("dialog").textContent).toBe("Body");
  });
});

describe("Command", () => {
  function List() {
    return (
      <CommandList>
        <CommandEmpty>No results</CommandEmpty>
        <CommandGroup heading="Go to">
          <CommandItem>
            Inbox <CommandShortcut>G I</CommandShortcut>
          </CommandItem>
          <CommandItem>Settings</CommandItem>
        </CommandGroup>
        <CommandSeparator />
      </CommandList>
    );
  }

  it("points the input at the selected option and clears it when nothing matches", async () => {
    const ref = React.createRef<HTMLInputElement>();
    render(
      <Command>
        <CommandInput ref={ref} placeholder="Search" />
        <List />
      </Command>
    );
    const input = screen.getByPlaceholderText("Search");
    expect(ref.current).toBe(input);
    const selected = () => document.querySelector('[cmdk-item][aria-selected="true"]')?.id;
    await waitFor(() => expect(input.getAttribute("aria-activedescendant")).toBe(selected()));
    expect(selected()).toBeTruthy();

    // Unrelated DOM changes keep the same active option.
    await act(async () => {
      input.closest("[cmdk-root]")!.append(document.createElement("span"));
    });
    expect(input.getAttribute("aria-activedescendant")).toBe(selected());

    await act(async () => {
      fireEvent.change(input, { target: { value: "zzz" } });
    });
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
    expect(screen.getByText("No results")).toBeTruthy();
  });

  it("works without a ref", () => {
    render(
      <Command>
        <CommandInput placeholder="Search" />
        <List />
      </Command>
    );
    expect(screen.getByPlaceholderText("Search")).toBeTruthy();
  });

  it("opens as a dialog and forwards a callback ref", () => {
    const ref = vi.fn();
    render(
      <CommandDialog open>
        <CommandInput ref={ref} placeholder="Search" />
        <List />
      </CommandDialog>
    );
    expect(screen.getByRole("dialog", { name: "Command palette" })).toBeTruthy();
    expect(ref).toHaveBeenCalledWith(screen.getByPlaceholderText("Search"));
  });
});
