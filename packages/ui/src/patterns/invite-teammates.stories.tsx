import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Button } from "../components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/dialog";
import { Input } from "../components/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/select";

const meta = {
  title: "Page patterns/Invite teammates",
  tags: ["page-pattern"],
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;

/**
 * Form flow from project settings: invite a teammate by email with a role, in a dialog that
 * opens on load. Start here for any create or edit form that lives in a dialog.
 * Uses: Dialog, Input, Select, Button.
 */
export const Default: StoryObj = {
  render: function Render() {
    const [open, setOpen] = useState(true);
    const [email, setEmail] = useState("");
    const [role, setRole] = useState("member");
    const [sent, setSent] = useState<string | null>(null);
    const valid = /^\S+@\S+\.\S+$/.test(email);

    return (
      <div className="grid min-h-dvh place-items-center bg-surface-2 p-6 font-sans text-sm text-text-strong">
        <div className="grid justify-items-center gap-3">
          {sent && <p role="status">Invite sent to {sent}.</p>}
          <Button onClick={() => setOpen(true)}>Invite teammate</Button>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Invite a teammate</DialogTitle>
              <DialogDescription>They get an email and join Marketing site with this role.</DialogDescription>
            </DialogHeader>
            <form
              id="invite"
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (!valid) return;
                setSent(email);
                setEmail("");
                setOpen(false);
              }}
            >
              <label className="grid gap-1.5">
                Email
                <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={email !== "" && !valid} required />
              </label>
              <label className="grid gap-1.5">
                Role
                <Select value={role} onValueChange={setRole}>
                  <SelectTrigger aria-label="Role">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="admin">Admin</SelectItem>
                    <SelectItem value="member">Member</SelectItem>
                    <SelectItem value="guest">Guest</SelectItem>
                  </SelectContent>
                </Select>
              </label>
            </form>
            <DialogFooter>
              <DialogClose asChild>
                <Button intent="neutral" emphasis="stroke">Cancel</Button>
              </DialogClose>
              <Button type="submit" form="invite" disabled={!valid}>
                Send invite
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    );
  },
};
