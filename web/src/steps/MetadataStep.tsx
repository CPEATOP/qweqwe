import { useRef, useState } from "react";
import type { TokenMetadata } from "../lib/types";
import { Input, Label, Textarea, cx } from "../components/ui";
import { IconImage, IconUpload, IconX } from "../components/icons";

interface MetadataStepProps {
 metadata: TokenMetadata;
 onChange: (patch: Partial<TokenMetadata>) => void;
}

export function MetadataStep({ metadata, onChange }: MetadataStepProps) {
 const inputRef = useRef<HTMLInputElement>(null);
 const [dragging, setDragging] = useState(false);

 const handleFile = (file: File | undefined) => {
 if (!file || !file.type.startsWith("image/")) {
 return;
 }
 const reader = new FileReader();
 reader.onload = () => {
 onChange({
 imageDataUrl: typeof reader.result === "string" ? reader.result : null,
 imageName: file.name,
 });
 };
 reader.readAsDataURL(file);
 };

 const clearImage = () => onChange({ imageDataUrl: null, imageName: null });

 return (
 <div className="animate-fade-up">
 <div className="mb-6">
 <h2 className="text-lg font-semibold text-white">Token metadata</h2>
 <p className="mt-1 text-sm text-slate-400">
 Name, symbol, description, and artwork for the token you are launching.
 </p>
 </div>

 <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
 <div className="space-y-4 lg:col-span-3">
 <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
 <div>
 <Label htmlFor="token-name">Token name</Label>
 <Input
 id="token-name"
 placeholder="e.g. Solana Doge"
 maxLength={32}
 value={metadata.name}
 onChange={(e) => onChange({ name: e.target.value })}
 />
 </div>
 <div>
 <Label htmlFor="token-ticker" hint="max 10">
 Ticker
 </Label>
 <div className="relative">
 <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-semibold text-slate-500">
 $
 </span>
 <Input
 id="token-ticker"
 className="pl-7 font-mono uppercase tracking-wide"
 placeholder="DOGE"
 maxLength={10}
 value={metadata.ticker}
 onChange={(e) =>
 onChange({ ticker: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") })
 }
 />
 </div>
 </div>
 </div>

 <div>
 <Label htmlFor="token-desc" hint={metadata.description.length + "/500"}>
 Description
 </Label>
 <Textarea
 id="token-desc"
 rows={4}
 maxLength={500}
 placeholder="Tell the world what this token is about..."
 value={metadata.description}
 onChange={(e) => onChange({ description: e.target.value })}
 />
 </div>
 <div>
 <Label htmlFor="token-website">Website (optional)</Label>
 <Input id="token-website" placeholder="https://yourtoken.com" value={metadata.website || ""} onChange={(e) => onChange({ website: e.target.value })} />
 </div>
 <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
 <div>
 <Label htmlFor="token-twitter">X / Twitter (optional)</Label>
 <Input id="token-twitter" placeholder="@yourtoken" value={metadata.twitter || ""} onChange={(e) => onChange({ twitter: e.target.value })} />
 </div>
 <div>
 <Label htmlFor="token-telegram">Telegram (optional)</Label>
 <Input id="token-telegram" placeholder="@yourtoken" value={metadata.telegram || ""} onChange={(e) => onChange({ telegram: e.target.value })} />
 </div>
 </div>
 </div>

 <div className="space-y-4 lg:col-span-2">
 <div>
 <Label>Token image</Label>
 <div
 onClick={() => inputRef.current?.click()}
 onDragOver={(e) => {
 e.preventDefault();
 setDragging(true);
 }}
 onDragLeave={() => setDragging(false)}
 onDrop={(e) => {
 e.preventDefault();
 setDragging(false);
 handleFile(e.dataTransfer.files?.[0]);
 }}
 className={cx(
 "relative flex aspect-square cursor-pointer flex-col items-center justify-center gap-2 overflow-hidden rounded-none border-2 border-dashed text-center transition-colors",
 dragging
 ? "border-white"
 : "border-white/10 bg-ink-850/60 hover:border-white/25",
 )}
 >
 {metadata.imageDataUrl ? (
 <>
 <img
 src={metadata.imageDataUrl}
 alt="Token artwork"
 className="absolute inset-0 h-full w-full object-cover"
 />
 <button
 type="button"
 onClick={(e) => {
 e.stopPropagation();
 clearImage();
 }}
 className="absolute right-2 top-2 grid h-7 w-7 place-items-center rounded-full bg-black/60 text-white transition-colors hover:bg-black/80"
 >
 <IconX size={14} />
 </button>
 </>
 ) : (
 <>
 <div className="grid h-12 w-12 place-items-center rounded-full bg-white/5 text-slate-400">
 <IconUpload size={20} />
 </div>
 <div className="text-sm font-medium text-slate-300">Drop image or click</div>
 <div className="text-xs text-slate-500">PNG, JPG or GIF</div>
 </>
 )}
 <input
 ref={inputRef}
 type="file"
 accept="image/*"
 className="hidden"
 onChange={(e) => handleFile(e.target.files?.[0] ?? undefined)}
 />
 </div>
 </div>

 <div className="rounded-none border border-white/5 bg-ink-850/60 p-4">
 <div className="mb-2.5 text-[11px] font-medium uppercase tracking-wider text-slate-500">
 Live preview
 </div>
 <div className="flex items-center gap-3">
 <div className="h-12 w-12 shrink-0 overflow-hidden rounded-full">
 {metadata.imageDataUrl ? (
 <img src={metadata.imageDataUrl} alt="" className="h-full w-full object-cover" />
 ) : (
 <div className="grid h-full w-full place-items-center bg-white text-lg font-bold text-black">
 {(metadata.ticker || metadata.name || "?").slice(0, 1).toUpperCase()}
 </div>
 )}
 </div>
 <div className="min-w-0">
 <div className="truncate font-semibold text-white">
 {metadata.name || "Token name"}
 </div>
 <div className="font-mono text-xs text-white">
 ${metadata.ticker || "TICKER"}
 </div>
 </div>
 </div>
 {metadata.description ? (
 <p className="mt-3 line-clamp-3 text-xs leading-relaxed text-slate-400">
 {metadata.description}
 </p>
 ) : null}
 </div>
 </div>
 </div>
 </div>
 );
}
