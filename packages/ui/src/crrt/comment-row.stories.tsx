import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { CommentRow, type Comment } from "./comment-row";

const meta = {
  title: "CRRT Patterns/CommentRow",
  component: CommentRow,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof CommentRow>;

export default meta;

export const Default: StoryObj = {
  render: function Render() {
    const comments: Comment[] = [
      { id: "1", pin: 1, author: "Ana Pérez", body: "The CTA sits below the fold on laptops.", page: "/pricing", selector: "button.cta", status: "open", createdAt: "4m" },
      { id: "2", pin: 2, author: "Leo Park", body: "Use the brand orange on the badge.", page: "/pricing", selector: ".plan-badge", status: "agent", createdAt: "12m" },
      { id: "3", pin: 3, author: "Ana Pérez", body: "Header overlaps the logo at 375px.", page: "/", selector: "header nav", status: "testing", createdAt: "1h" },
      { id: "4", pin: 4, author: "Mia Chen", body: "Typo in the FAQ title.", page: "/faq", selector: "h2", status: "fixed", createdAt: "2d" },
    ];
    const [selected, setSelected] = useState("2");
    return (
      <div className="grid">
        {comments.map((c) => (
          <CommentRow key={c.id} comment={c} selected={c.id === selected} onSelect={setSelected} />
        ))}
      </div>
    );
  },
};
