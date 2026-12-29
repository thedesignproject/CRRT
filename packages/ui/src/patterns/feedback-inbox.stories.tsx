import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Inbox, MoreHorizontal } from "lucide-react";
import { Button } from "../components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/dropdown-menu";
import {
  AppShell,
  CommentRow,
  EmptyState,
  FilterTabs,
  PinnedPreview,
  ShortcutBar,
  Thread,
  TopBar,
  type Comment,
} from "../crrt";

const meta = {
  title: "Page patterns/Feedback inbox",
  tags: ["page-pattern"],
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;

/**
 * The dashboard's feedback screen: workspace shell, status filters, the comment list and the
 * selected comment's pinned preview, thread and actions. Start here for any list-plus-detail screen.
 * Uses: AppShell, TopBar, FilterTabs, CommentRow, EmptyState, PinnedPreview, Thread, ShortcutBar,
 * Button, DropdownMenu.
 */
export const Default: StoryObj = {
  render: function Render() {
    type Status = "all" | Comment["status"];
    const comments: Comment[] = [
      { id: "1", pin: 1, author: "Ana Pérez", body: "The CTA sits below the fold on laptops.", page: "/pricing", selector: "button.cta", status: "open", createdAt: "4m" },
      { id: "2", pin: 2, author: "Leo Park", body: "Use the brand orange on the badge.", page: "/pricing", selector: ".plan-badge", status: "agent", createdAt: "12m" },
      { id: "3", pin: 3, author: "Ana Pérez", body: "Header overlaps the logo at 375px.", page: "/", selector: "header nav", status: "testing", createdAt: "1h" },
    ];
    const [filter, setFilter] = useState<Status>("all");
    const [selectedId, setSelectedId] = useState("2");
    const visible = comments.filter((c) => filter === "all" || c.status === filter);
    const selected = comments.find((c) => c.id === selectedId);
    const count = (s: Status) => comments.filter((c) => s === "all" || c.status === s).length;

    return (
      <AppShell
        workspace="Acme"
        activeId="feedback"
        nav={[
          { id: "feedback", label: "Feedback", count: comments.length },
          { id: "agent-runs", label: "Agent runs" },
          { id: "settings", label: "Settings" },
        ]}
        topBar={<TopBar crumbs={["Marketing site", "Feedback"]} />}
      >
        <div className="grid gap-6 p-6 lg:grid-cols-2">
          <section aria-label="Comments" className="grid content-start gap-3">
            <FilterTabs
              label="Status"
              value={filter}
              onChange={setFilter}
              options={[
                { id: "all", label: "All", count: count("all") },
                { id: "open", label: "Open", count: count("open") },
                { id: "agent", label: "Agent", count: count("agent") },
                { id: "testing", label: "Testing", count: count("testing") },
                { id: "fixed", label: "Done", count: count("fixed") },
              ]}
            />
            {visible.length ? (
              <div className="grid">
                {visible.map((c) => (
                  <CommentRow key={c.id} comment={c} selected={c.id === selectedId} onSelect={setSelectedId} />
                ))}
              </div>
            ) : (
              <EmptyState icon={<Inbox />} title="Nothing here">
                No comments have this status yet.
              </EmptyState>
            )}
            <ShortcutBar shortcuts={[{ keys: ["J", "K"], label: "Move" }, { keys: ["E"], label: "Done" }, { keys: ["R"], label: "Reply" }]} />
          </section>
          {selected && (
            <section aria-label={`Comment ${selected.pin}`} className="grid content-start gap-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-semibold">{selected.body}</h2>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button intent="neutral" emphasis="ghost" size="sm" iconOnly aria-label="More actions">
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem>Mark done</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel>Send to</DropdownMenuLabel>
                    <DropdownMenuItem>GitHub</DropdownMenuItem>
                    <DropdownMenuItem>Linear</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem intent="error">Delete</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              <PinnedPreview url={`app.acme.com${selected.page}`} pin={selected.pin} />
              <Thread
                onReply={() => {}}
                messages={[
                  { id: "1", author: selected.author, body: selected.body, time: selected.createdAt },
                  { id: "2", author: "Claude Code", body: "Swapped .plan-badge to the carrot token. Ready to test.", time: "3m", agent: true },
                ]}
              />
            </section>
          )}
        </div>
      </AppShell>
    );
  },
};
