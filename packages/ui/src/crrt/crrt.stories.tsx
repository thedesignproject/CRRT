import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import {
  CommandBlock,
  ConnectionStatus,
  PromptBlock,
  QuotaMeter,
  SegmentedTabs,
  SetupChecklist,
  UploadDropzone,
} from ".";

const meta = { title: "CRRT Patterns/Connect", parameters: { layout: "padded" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const Frame = ({ children }: { children: React.ReactNode }) => (
  <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{children}</div>
);

export const Command: Story = {
  render: () => (
    <Frame>
      <CommandBlock
        command="claude mcp add --scope user --transport http crrt https://crrt.ai/mcp"
        steps={["Run it once per machine.", "Restart your agent."]}
      />
    </Frame>
  ),
};

/** `copyLabel` names the button for text that isn't a prompt, such as a script tag. */
export const Prompt: Story = {
  render: () => (
    <Frame>
      <div className="flex flex-col gap-4">
        <PromptBlock
          header={<span className="px-1.5 font-medium text-text-body">Paste this into your coding agent</span>}
          prompt="Set up CRRT visual feedback in this site for project proj_acme."
          highlight={["proj_acme"]}
        />
        <PromptBlock
          header={<span className="px-1.5 font-medium text-text-body">Paste this into your site’s &lt;head&gt;</span>}
          prompt={'<script src="https://cdn.jsdelivr.net/npm/@thedesignproject/crrt@0/dist/crrt.js" data-project="proj_acme" defer></script>'}
          highlight={["proj_acme"]}
          copyLabel="Copy tag"
        />
      </div>
    </Frame>
  ),
};

export const ClientTabs: Story = {
  render: function Render() {
    const [v, setV] = useState("Claude Code");
    return (
      <Frame>
        <SegmentedTabs label="Agent client" options={["Claude Code", "Codex", "Cursor", "Claude", "Other"]} value={v} onChange={setV} />
      </Frame>
    );
  },
};

export const Connection: Story = {
  render: () => (
    <Frame>
      <div className="flex flex-col gap-3">
        <ConnectionStatus state="waiting" />
        <ConnectionStatus state="connected" client="Claude Code" />
        <ConnectionStatus state="failed" />
      </div>
    </Frame>
  ),
};

export const Quota: Story = {
  render: () => (
    <Frame>
      <div className="flex flex-col gap-4">
        <QuotaMeter plan="Free" used={2} limit={25} />
        <QuotaMeter plan="Free" used={18} limit={25} upgradeHref="#" />
      </div>
    </Frame>
  ),
};

export const Checklist: Story = {
  render: () => (
    <Frame>
      <SetupChecklist
        className="w-56"
        steps={[
          { id: "a", label: "Connect your agent", done: true },
          { id: "w", label: "Install the widget" },
          { id: "t", label: "Invite your team" },
          { id: "s", label: "Connect Storybook", optional: true, href: "#" },
        ]}
      />
    </Frame>
  ),
};

export const Dropzone: Story = { render: () => <Frame><UploadDropzone /></Frame> };
