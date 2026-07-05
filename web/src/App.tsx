import { useMemo, useState } from "react";
import { Header } from "./components/Header";
import { Stepper, type StepperStep } from "./components/Stepper";
import { Button, Card } from "./components/ui";
import {
 IconChevronLeft,
 IconChevronRight,
 IconImage,
 IconLayers,
 IconRocket,
 IconSettings,
 IconWallet,
} from "./components/icons";
import { usePhantom } from "./lib/usePhantom";
import { getToken, launch, setToken as persistToken, type ApiJob } from "./lib/api";
import { generateWallets, solToLamports } from "./lib/solana";
import type {
 GeneratedWallet,
 LaunchSettings,
 TokenMetadata,
 WizardMode,
} from "./lib/types";
import { MetadataStep } from "./steps/MetadataStep";
import { ModeStep } from "./steps/ModeStep";
import { WalletsStep } from "./steps/WalletsStep";
import { SettingsStep } from "./steps/SettingsStep";
import { ReviewStep } from "./steps/ReviewStep";

const STEPS: StepperStep[] = [
 { id: 0, title: "Metadata", icon: <IconImage size={16} /> },
 { id: 1, title: "Mode", icon: <IconLayers size={16} /> },
 { id: 2, title: "Wallets", icon: <IconWallet size={16} /> },
 { id: 3, title: "Settings", icon: <IconSettings size={16} /> },
 { id: 4, title: "Review", icon: <IconRocket size={16} /> },
];

const EMPTY_METADATA: TokenMetadata = {
 name: "",
 ticker: "",
 description: "",
 imageDataUrl: null,
 imageName: null,
 website: "",
 twitter: "",
 telegram: "",
};

export default function App() {
 const phantom = usePhantom();
 const [token, setTokenState] = useState<string>(() => getToken());
 const [step, setStep] = useState(0);
 const [maxReached, setMaxReached] = useState(0);

 const [metadata, setMetadata] = useState<TokenMetadata>(EMPTY_METADATA);
 const [mode, setMode] = useState<WizardMode | null>(null);
 const [wallets, setWallets] = useState<GeneratedWallet[]>(() => generateWallets(5));
 const [settings, setSettings] = useState<LaunchSettings>({ slippagePct: 1, tip: "normal" });

 const [launching, setLaunching] = useState(false);
 const [launchJob, setLaunchJob] = useState<ApiJob | null>(null);
 const [launchError, setLaunchError] = useState<string | null>(null);

 const tokenSet = token.trim() !== "";

 const updateToken = (next: string) => {
 persistToken(next);
 setTokenState(next);
 };
 const patchMetadata = (patch: Partial<TokenMetadata>) =>
 setMetadata((prev) => ({ ...prev, ...patch }));
 const patchSettings = (patch: Partial<LaunchSettings>) =>
 setSettings((prev) => ({ ...prev, ...patch }));

 const stepValid = useMemo(() => {
 if (step === 0) {
 return metadata.name.trim() !== "" && metadata.ticker.trim() !== "";
 }
 if (step === 1) {
 return mode !== null;
 }
 return true;
 }, [step, metadata, mode]);

 const goTo = (target: number) => {
 if (target < 0 || target >= STEPS.length || target > maxReached) {
 return;
 }
 setStep(target);
 };
 const next = () => {
 if (!stepValid) {
 return;
 }
 const target = Math.min(step + 1, STEPS.length - 1);
 setStep(target);
 setMaxReached((m) => Math.max(m, target));
 };
 const back = () => setStep((s) => Math.max(0, s - 1));

 const onLaunch = () => {
 setLaunching(true);
 setLaunchJob(null);
 setLaunchError(null);
 const payload: Record<string, unknown> = {
 lamports: 1000,
 mode,
 slippageBps: Math.round(settings.slippagePct * 100),
 tip: settings.tip,
 metadata: {
 name: metadata.name,
 ticker: metadata.ticker,
 description: metadata.description,
 image: metadata.imageName,
 website: metadata.website,
 twitter: metadata.twitter,
 telegram: metadata.telegram,
 },
 wallets: wallets.map((w) => ({
 address: w.address,
 role: w.role,
 secretKey: w.secretKey,
 buyLamports: Number(solToLamports(w.fundSol)),
 })),
 };
 launch(payload, { onUpdate: (j) => setLaunchJob(j) })
 .then((finished) => setLaunchJob(finished))
 .catch((err) => setLaunchError(err instanceof Error ? err.message : "Launch failed"))
 .finally(() => setLaunching(false));
 };

 const onReset = () => {
 setLaunching(false);
 setLaunchJob(null);
 setLaunchError(null);
 setMetadata(EMPTY_METADATA);
 setMode(null);
 setWallets(generateWallets(5));
 setSettings({ slippagePct: 1, tip: "normal" });
 setStep(0);
 setMaxReached(0);
 };

 const renderStep = () => {
 if (step === 0) {
 return <MetadataStep metadata={metadata} onChange={patchMetadata} />;
 }
 if (step === 1) {
 return <ModeStep mode={mode} onSelect={setMode} />;
 }
 if (step === 2) {
 return <WalletsStep wallets={wallets} setWallets={setWallets} tokenSet={tokenSet} />;
 }
 if (step === 3) {
 return <SettingsStep settings={settings} onChange={patchSettings} />;
 }
 return (
 <ReviewStep
 metadata={metadata}
 mode={mode}
 wallets={wallets}
 settings={settings}
 phantom={phantom}
 tokenSet={tokenSet}
 launching={launching}
 job={launchJob}
 jobError={launchError}
 onLaunch={onLaunch}
 onReset={onReset}
 />
 );
 };

 const isLast = step === STEPS.length - 1;

 return (
 <div className="min-h-screen">
 <Header phantom={phantom} token={token} onTokenChange={updateToken} />
 <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
 <div className="mb-8">
 <Stepper steps={STEPS} current={step} maxReached={maxReached} onStepClick={goTo} />
 </div>
 <Card className="p-5 sm:p-7">{renderStep()}</Card>
 <div className="mt-6 flex items-center justify-between gap-3">
 <Button
 variant="ghost"
 onClick={back}
 disabled={step === 0}
 leftIcon={<IconChevronLeft size={16} />}
 >
 Back
 </Button>
 {isLast ? (
 <span className="text-xs text-slate-500">Launch from the panel above</span>
 ) : (
 <Button
 onClick={next}
 disabled={!stepValid}
 rightIcon={<IconChevronRight size={16} />}
 >
 Continue
 </Button>
 )}
 </div>
 <footer className="mt-10 text-center text-xs text-slate-600">
 Bundle Studio - all jobs run as dry runs unless EXECUTE is enabled on the backend.
 </footer>
 </main>
 </div>
 );
}
