import type { Meta, StoryObj } from "@storybook/react-vite";
import { AppShell, TopBar } from "./app-shell";

const meta = {
  title: "CRRT Patterns/AppShell",
  component: AppShell,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof AppShell>;

export default meta;

export const Default: StoryObj = {
  parameters: { layout: "fullscreen" },
  render: () => (
    <AppShell
      workspace="Acme"
      activeId="feedback"
      nav={[
        { id: "feedback", label: "Feedback", count: 4 },
        { id: "agent-runs", label: "Agent runs" },
        { id: "settings", label: "Settings" },
      ]}
      topBar={<TopBar crumbs={["Marketing site", "Feedback"]} />}
    >
      <p className="p-6 text-text-body">4 open comments on Marketing site.</p>
    </AppShell>
  ),
};
