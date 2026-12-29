import type { Meta, StoryObj } from "@storybook/react-vite";
import { NavLink } from "../../../src/design-system/components/nav-link";

const meta = { title: "Landing/NavLink", component: NavLink, tags: ["autodocs"] } satisfies Meta<typeof NavLink>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { render: () => <NavLink href="#pricing">Pricing</NavLink> };
