import type { Meta, StoryObj } from "@storybook/react-vite";
import { UploadDropzone } from "./upload-dropzone";

const meta = {
  title: "CRRT Patterns/UploadDropzone",
  component: UploadDropzone,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof UploadDropzone>;

export default meta;

export const Default: StoryObj = {
  render: () => <UploadDropzone />,
};
