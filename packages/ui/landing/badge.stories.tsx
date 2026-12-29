import type { Meta, StoryObj } from "@storybook/react-vite";
import { Badge } from "../../../src/design-system/components/badge";

const meta = { title: "Landing/Badge", component: Badge, tags: ["autodocs"] } satisfies Meta<typeof Badge>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { render: () => <Badge>2 months free</Badge> };
