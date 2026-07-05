import type {
 ButtonHTMLAttributes,
 InputHTMLAttributes,
 ReactNode,
 TextareaHTMLAttributes,
} from "react";

export function cx(...parts: Array<string | false | null | undefined>): string {
 return parts.filter(Boolean).join(" ");
}

export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
 return (
 <span
 className={cx(
 "inline-block animate-spin rounded-full border-2 border-current border-t-transparent",
 className,
 )}
 style={{ width: size, height: size }}
 aria-hidden="true"
 />
 );
}

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "subtle";
type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
 variant?: ButtonVariant;
 size?: ButtonSize;
 loading?: boolean;
 leftIcon?: ReactNode;
 rightIcon?: ReactNode;
}

const VARIANT: Record<ButtonVariant, string> = {
 primary:
 "bg-white text-black hover:bg-neutral-200 border border-white",
 secondary:
 "border border-white bg-transparent text-white hover:bg-white hover:text-black",
 ghost: "text-white hover:bg-white/10",
 danger: "bg-white text-black hover:bg-neutral-200 border border-white",
 subtle: "border border-white/20 bg-transparent text-white hover:border-white",
};

const SIZE: Record<ButtonSize, string> = {
 sm: "h-8 gap-1.5 px-3 text-xs",
 md: "h-10 gap-2 px-4 text-sm",
 lg: "h-12 gap-2.5 px-6 text-base",
};

export function Button({
 variant = "primary",
 size = "md",
 loading = false,
 leftIcon,
 rightIcon,
 className,
 children,
 disabled,
 type = "button",
 ...rest
}: ButtonProps) {
 return (
 <button
 type={type}
 disabled={disabled || loading}
 className={cx(
 "inline-flex select-none items-center justify-center rounded-none font-semibold transition-all duration-150",
 "focus:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950",
 "active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100",
 VARIANT[variant],
 SIZE[size],
 className,
 )}
 {...rest}
 >
 {loading ? <Spinner /> : leftIcon}
 {children}
 {loading ? null : rightIcon}
 </button>
 );
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
 return (
 <div
 className={cx(
 "border border-white/10 bg-black",
 className,
 )}
 >
 {children}
 </div>
 );
}

export type Tone =
 | "neutral"
 | "brand"
 | "accent"
 | "success"
 | "warning"
 | "danger";

const TONE: Record<Tone, string> = {
 neutral: "border-white/10 bg-white/5 text-slate-300",
 brand: "border-white/30 bg-white/10 text-white",
 accent: "border-white/30 bg-white/10 text-white",
 success: "border-emerald-500/30 bg-emerald-500/15 text-emerald-300",
 warning: "border-amber-500/30 bg-amber-500/15 text-amber-300",
 danger: "border-red-500/30 bg-red-500/15 text-red-300",
};

export function Badge({
 tone = "neutral",
 className,
 children,
}: {
 tone?: Tone;
 className?: string;
 children: ReactNode;
}) {
 return (
 <span
 className={cx(
 "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium",
 TONE[tone],
 className,
 )}
 >
 {children}
 </span>
 );
}

export function Label({
 children,
 htmlFor,
 hint,
}: {
 children: ReactNode;
 htmlFor?: string;
 hint?: ReactNode;
}) {
 return (
 <label
 htmlFor={htmlFor}
 className="mb-1.5 flex items-center justify-between text-sm font-medium text-slate-300"
 >
 <span>{children}</span>
 {hint ? <span className="text-xs font-normal text-slate-500">{hint}</span> : null}
 </label>
 );
}

const FIELD =
 "w-full rounded-none border border-white/10 bg-black px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 transition-colors focus:border-white focus:outline-none focus:ring-1 focus:ring-white";

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
 return <input className={cx(FIELD, className)} {...rest} />;
}

export function Textarea({
 className,
 ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
 return <textarea className={cx(FIELD, "resize-none", className)} {...rest} />;
}
