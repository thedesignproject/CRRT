import type { Meta, StoryObj } from "@storybook/react-vite";
import { Surface } from "../../../src/design-system/components/surface";

const meta = { title: "Landing/Surface", component: Surface, tags: ["autodocs"] } satisfies Meta<typeof Surface>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { render: () => <Surface style={{ padding: 24 }}>Product demo</Surface> };
