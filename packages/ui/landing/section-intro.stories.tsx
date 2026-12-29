import type { Meta, StoryObj } from "@storybook/react-vite";
import { SectionIntro } from "../../../src/design-system/components/section-intro";

const meta = { title: "Landing/SectionIntro", component: SectionIntro, tags: ["autodocs"] } satisfies Meta<typeof SectionIntro>;
export default meta;
type Story = StoryObj;

export const Default: Story = { render: () => <SectionIntro title="Two ways to start" description="Choose the path that fits your product." /> };
