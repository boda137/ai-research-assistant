"use client";

import { BookOpen, GitCompareArrows, Zap, type LucideIcon } from "lucide-react";

import type { ResearchMode } from "@/lib/api";

interface ModeOption {
  id: ResearchMode;
  label: string;
  hint: string;
  example: string;
  icon: LucideIcon;
}

export const MODES: readonly ModeOption[] = [
  {
    id: "concise",
    label: "Concise",
    hint: "Bulleted executive summary",
    example: "What is retrieval-augmented generation, and when is it worth using?",
    icon: Zap,
  },
  {
    id: "deep_dive",
    label: "Deep Dive",
    hint: "Full breakdown with examples and trade-offs",
    example: "Explain how the Raft consensus algorithm keeps replicas consistent.",
    icon: BookOpen,
  },
  {
    id: "comparative",
    label: "Comparative",
    hint: "Pros, cons and use cases side by side",
    example: "Compare REST, GraphQL and gRPC for a mobile backend.",
    icon: GitCompareArrows,
  },
];

interface ModeSelectorProps {
  value: ResearchMode;
  onChange: (mode: ResearchMode) => void;
  disabled?: boolean;
}

export default function ModeSelector({ value, onChange, disabled = false }: ModeSelectorProps) {
  return (
    <fieldset disabled={disabled} className="flex flex-wrap gap-1.5 sm:gap-2">
      <legend className="sr-only">Research mode</legend>
      {MODES.map(({ id, label, hint, icon: Icon }) => (
        // Native radios provide arrow-key navigation and screen reader semantics.
        <label key={id} title={hint} className={disabled ? "opacity-60" : "cursor-pointer"}>
          <input
            type="radio"
            name="research-mode"
            value={id}
            checked={value === id}
            onChange={() => onChange(id)}
            className="peer sr-only"
          />
          <span className="flex items-center gap-1.5 rounded-full border border-edge bg-card px-2.5 py-1.5 text-sm sm:px-3 font-medium text-slate-300 transition-colors hover:border-slate-500 peer-checked:border-accent peer-checked:bg-accent/15 peer-checked:text-sky-200 peer-focus-visible:ring-2 peer-focus-visible:ring-accent">
            <Icon aria-hidden className="size-4" />
            {label}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
