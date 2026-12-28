import { useEffect, useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, PhoneCall, PhoneOff, Play, Plus, RefreshCw, ShieldCheck, TestTube2 } from "lucide-react";
import { toast } from "sonner";
import { Topbar } from "@/components/topbar";
import { PermissionGate } from "@/components/permission-gate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { usePermissions } from "@/hooks/use-permissions";
import { useProperty } from "@/context/property-context";
import {
  endVoiceCallSimulation,
  executeVoiceToolSimulation,
  getVoiceAiOverview,
  getVoiceAvailabilityPreview,
  getVoiceCallDetails,
  saveVoiceAgent,
  saveVoiceAgentConfig,
  saveVoiceKnowledge,
  saveVoiceNumber,
  saveVoiceTransferContact,
  simulateVoiceInboundCall,
} from "@/lib/voice-ai.functions";

export const Route = createFileRoute("/_authenticated/operations/voice-ai")({
  head: () => ({
    meta: [
      { title: "Voice AI | Hotel Excella Ops" },
      { name: "description", content: "Manage property-isolated HEOS Voice AI agents, numbers, knowledge, transfers, and call history." },
      { property: "og:url", content: "https://hotelexcellaops.lovable.app/operations/voice-ai" },
    ],
    links: [{ rel: "canonical", href: "https://hotelexcellaops.lovable.app/operations/voice-ai" }],
  }),
  component: VoiceAiPage,
});

const LANGUAGE_OPTIONS = [
  { value: "en-IN", label: "English" },
  { value: "te-IN", label: "Telugu" },
  { value: "hi-IN", label: "Hindi" },
];

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="grid gap-1.5 text-sm"><span className="font-medium text-foreground">{label}</span>{children}</label>;
}

function formatDuration(seconds?: number | null) {
  if (seconds == null || seconds < 0) return "—";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function EmptyState({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">{children}</div>;
}

function VoiceAiPage() {
  const { activePropertyId } = useProperty();
  const { has } = usePermissions();
  const queryClient = useQueryClient();
  const canManage = has("voice_ai.manage");
  const selectedProperty = activePropertyId === "all" ? undefined : activePropertyId;
  const overviewQuery = useQuery({
    queryKey: ["voice-ai-overview", selectedProperty ?? "all"],
    queryFn: () => getVoiceAiOverview({ data: selectedProperty ? { property_id: selectedProperty } : {} }),
  });
  const overview = overviewQuery.data;
  const properties = overview?.properties ?? [];
  const [formPropertyId, setFormPropertyId] = useState("");
  const [configAgentId, setConfigAgentId] = useState("");
  const [numberAgentId, setNumberAgentId] = useState("");
  const [agentForm, setAgentForm] = useState({ name: "", persona: "", provider_key: "unselected" });
  const [configForm, setConfigForm] = useState({ version: 1, languages: ["en-IN", "te-IN", "hi-IN"], fallback_language: "en-IN", voice: "", greeting: "", max_call_seconds: 900, enable_guest_service_requests: false });
  const [numberForm, setNumberForm] = useState({ did_e164: "", provider_key: "exotel", provider_number_ref: "", active: false });
  const [knowledgeForm, setKnowledgeForm] = useState({ title: "", content: "", language: "en-IN", status: "draft" as "draft" | "verified" | "disabled" });
  const [contactForm, setContactForm] = useState({ label: "", destination_e164: "", priority: 1, is_fallback: false });
  const [testForm, setTestForm] = useState({ did_e164: "", check_in: "", check_out: "" });
  const [sandboxForm, setSandboxForm] = useState({ did_e164: "", from_phone: "+919876543210", provider_key: "exotel" });
  const [activeSession, setActiveSession] = useState<{
    callId: string;
    providerCallId: string;
    did_e164: string;
    from_phone: string;
    provider_key: string;
    route: { propertyId: string; propertyName: string; agentName: string; did: string; configId: string };
  } | null>(null);
  const [sandboxError, setSandboxError] = useState<string | null>(null);
  const [toolAvailForm, setToolAvailForm] = useState({ checkIn: "", checkOut: "", guests: 2 });
  const [toolBookingForm, setToolBookingForm] = useState({ bookingRef: "", guestPhone: "", checkInDate: "" });
  const [toolTransferDept, setToolTransferDept] = useState("");
  const [toolResult, setToolResult] = useState<{ toolName: string; result: unknown } | null>(null);
  const [selectedCallId, setSelectedCallId] = useState<string | null>(null);

  useEffect(() => {
    const fallback = selectedProperty ?? properties[0]?.id ?? "";
    if (!formPropertyId || !properties.some((p) => p.id === formPropertyId)) setFormPropertyId(fallback);
  }, [formPropertyId, properties, selectedProperty]);

  const agents = useMemo(() => overview?.agents ?? [], [overview?.agents]);
  const propertyAgents = useMemo(() => agents.filter((a) => a.property_id === formPropertyId), [agents, formPropertyId]);
  useEffect(() => {
    if (!propertyAgents.some((a) => a.id === configAgentId)) setConfigAgentId(propertyAgents[0]?.id ?? "");
    if (!propertyAgents.some((a) => a.id === numberAgentId)) setNumberAgentId(propertyAgents[0]?.id ?? "");
  }, [propertyAgents, configAgentId, numberAgentId]);

  const agentFn = useServerFn(saveVoiceAgent);
  const configFn = useServerFn(saveVoiceAgentConfig);
  const numberFn = useServerFn(saveVoiceNumber);
  const knowledgeFn = useServerFn(saveVoiceKnowledge);
  const contactFn = useServerFn(saveVoiceTransferContact);
  const previewFn = useServerFn(getVoiceAvailabilityPreview);
  const simulateCallFn = useServerFn(simulateVoiceInboundCall);
  const runToolFn = useServerFn(executeVoiceToolSimulation);
  const endCallFn = useServerFn(endVoiceCallSimulation);
  const callDetailsQuery = useQuery({
    queryKey: ["voice-call-details", selectedCallId],
    queryFn: () => getVoiceCallDetails({ data: { call_id: selectedCallId! } }),
    enabled: Boolean(selectedCallId),
  });
  const saveMutation = useMutation({
    mutationFn: async (job: { kind: "agent" | "config" | "number" | "knowledge" | "contact"; payload: any }) => {
      if (job.kind === "agent") return agentFn({ data: job.payload });
      if (job.kind === "config") return configFn({ data: job.payload });
      if (job.kind === "number") return numberFn({ data: job.payload });
      if (job.kind === "knowledge") return knowledgeFn({ data: job.payload });
      return contactFn({ data: job.payload });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["voice-ai-overview"] });
      toast.success("Voice AI configuration saved.");
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not save the Voice AI configuration."),
  });
  const previewMutation = useMutation({
    mutationFn: (payload: typeof testForm) => previewFn({ data: payload }),
    onError: (error) => toast.error(error instanceof Error ? error.message : "The simulated test could not run."),
  });
  const simulateCallMutation = useMutation({
    mutationFn: (payload: typeof sandboxForm) => simulateCallFn({ data: payload }),
    onSuccess: async (res, vars) => {
      if (!res.ok || !res.callId || !res.route) {
        setActiveSession(null);
        setSandboxError(res.code ?? "unmapped_number");
        return;
      }
      setSandboxError(null);
      setToolResult(null);
      setActiveSession({
        callId: res.callId,
        providerCallId: res.providerCallId,
        did_e164: vars.did_e164,
        from_phone: vars.from_phone,
        provider_key: vars.provider_key,
        route: res.route as { propertyId: string; propertyName: string; agentName: string; did: string; configId: string },
      });
      await queryClient.invalidateQueries({ queryKey: ["voice-ai-overview"] });
      toast.success("Simulated inbound call started.");
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not start simulated call."),
  });
  const toolMutation = useMutation({
    mutationFn: (payload: {
      callSessionId: string;
      toolName: "get_property_info" | "get_room_types" | "check_availability" | "get_transfer_target" | "search_booking";
      toolArgs?: Record<string, unknown>;
    }) => runToolFn({ data: payload }),
    onSuccess: (res) => {
      setToolResult({ toolName: res.toolName, result: res.result });
      toast.success(`Executed ${res.toolName}`);
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Tool execution failed."),
  });
  const endCallMutation = useMutation({
    mutationFn: () => {
      if (!activeSession) throw new Error("No active call session.");
      return endCallFn({
        data: {
          provider_call_id: activeSession.providerCallId,
          did_e164: activeSession.did_e164,
          from_phone: activeSession.from_phone,
          provider_key: activeSession.provider_key,
          duration_seconds: 65,
        },
      });
    },
    onSuccess: async () => {
      setActiveSession(null);
      await queryClient.invalidateQueries({ queryKey: ["voice-ai-overview"] });
      toast.success("Simulated call completed and logged to Call History.");
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not end simulated call."),
  });

  const propertyName = (id: string) => properties.find((p) => p.id === id)?.name ?? id;
  const save = (kind: "agent" | "config" | "number" | "knowledge" | "contact", payload: any) => saveMutation.mutateAsync({ kind, payload });
  const verifiedCount = (overview?.knowledge ?? []).filter((k) => k.status === "verified").length;
  const activeNumbers = (overview?.numbers ?? []).filter((n) => n.active).length;
  const enabledAgents = (overview?.agents ?? []).filter((a) => a.enabled).length;

  if (overviewQuery.isLoading) return <div className="p-8 text-sm text-muted-foreground">Loading Voice AI…</div>;
  if (overviewQuery.isError) return <div className="p-8 text-sm text-destructive">{overviewQuery.error instanceof Error ? overviewQuery.error.message : "Voice AI could not be loaded."}</div>;

  return (
    <PermissionGate anyOf={["voice_ai.manage", "voice_ai.calls.view"]}>
      <Topbar title="Voice AI" subtitle="Central technology. Independent property operations." />
      <div className="space-y-6 p-4 pb-24 md:p-6 md:pb-8 lg:p-8">
        <div className="flex items-start gap-3 rounded-xl border border-gold/25 bg-gold/5 p-4">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-gold" />
          <div className="text-sm"><p className="font-medium text-foreground">Simulation mode — no live calling</p><p className="mt-1 text-muted-foreground">Numbers and agents stay disabled until provider, compliance, and rollout approval. This console never places calls, records audio, creates bookings, or charges guests.</p></div>
        </div>

        <Tabs defaultValue="overview" className="space-y-5">
          <TabsList className="h-auto w-full flex-wrap justify-start">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            {canManage && <TabsTrigger value="agents">Agents</TabsTrigger>}
            {canManage && <TabsTrigger value="numbers">Phone Numbers</TabsTrigger>}
            {canManage && <TabsTrigger value="knowledge">Knowledge</TabsTrigger>}
            {canManage && <TabsTrigger value="transfers">Transfers</TabsTrigger>}
            <TabsTrigger value="calls">Call History</TabsTrigger>
            {canManage && <TabsTrigger value="test">Test Console</TabsTrigger>}
          </TabsList>

          <TabsContent value="overview" className="space-y-5">
            <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
              <Card><CardHeader className="pb-2"><CardDescription>Enabled agents</CardDescription><CardTitle className="text-3xl">{enabledAgents}</CardTitle></CardHeader><CardContent className="text-xs text-muted-foreground">{overview?.agents.length ?? 0} configured across the selected scope</CardContent></Card>
              <Card><CardHeader className="pb-2"><CardDescription>Active numbers</CardDescription><CardTitle className="text-3xl">{activeNumbers}</CardTitle></CardHeader><CardContent className="text-xs text-muted-foreground">One active DID per property</CardContent></Card>
              <Card><CardHeader className="pb-2"><CardDescription>Verified knowledge</CardDescription><CardTitle className="text-3xl">{verifiedCount}</CardTitle></CardHeader><CardContent className="text-xs text-muted-foreground">Only verified content may be spoken</CardContent></Card>
              <Card><CardHeader className="pb-2"><CardDescription>Recent calls</CardDescription><CardTitle className="text-3xl">{overview?.calls.length ?? 0}</CardTitle></CardHeader><CardContent className="text-xs text-muted-foreground">Last 100 records in this scope</CardContent></Card>
            </div>
            <Card><CardHeader><CardTitle>Rollout status</CardTitle><CardDescription>The foundation is ready; the live provider adapter is not connected.</CardDescription></CardHeader><CardContent className="grid gap-3 text-sm md:grid-cols-2"><p>✓ Property-scoped agents and configuration versions</p><p>✓ DID-to-property routing with fail-closed behavior</p><p>✓ Shared live availability and rate preview</p><p>✓ Call, action, transfer, usage, and audit tables</p><p>○ Provider media and webhook validation pending</p><p>○ Recording, booking writes, and outbound workflows pending approval</p></CardContent></Card>
          </TabsContent>

          {canManage && <TabsContent value="agents" className="space-y-5">
            <Card><CardHeader><CardTitle>Logical property agent</CardTitle><CardDescription>One agent per property. No hotel selector is exposed to callers.</CardDescription></CardHeader><CardContent>
              <form className="grid gap-4 md:grid-cols-2" onSubmit={async (e) => { e.preventDefault(); await save("agent", { ...agentForm, property_id: formPropertyId, enabled: false }); setAgentForm({ name: "", persona: "", provider_key: "unselected" }); }}>
                <Field label="Property"><select className="flex h-10 rounded-md border border-input bg-background px-3 text-sm" value={formPropertyId} onChange={(e) => setFormPropertyId(e.target.value)} required>{properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
                <Field label="Agent name"><Input value={agentForm.name} onChange={(e) => setAgentForm({ ...agentForm, name: e.target.value })} placeholder="e.g. Excella AI Reception" required /></Field>
                <Field label="Provider"><select className="flex h-10 rounded-md border border-input bg-background px-3 text-sm" value={agentForm.provider_key} onChange={(e) => setAgentForm({ ...agentForm, provider_key: e.target.value })}><option value="unselected">Not selected</option><option value="exotel">Exotel (evaluation)</option><option value="openai-sip">OpenAI SIP (evaluation)</option><option value="verloop">Verloop (evaluation)</option></select></Field>
                <div className="md:col-span-2"><Field label="Persona and operating boundaries"><Textarea value={agentForm.persona} onChange={(e) => setAgentForm({ ...agentForm, persona: e.target.value })} placeholder="Property-approved tone, boundaries, and escalation behavior." rows={3} /></Field></div>
                <Button type="submit" disabled={saveMutation.isPending || !formPropertyId}><Plus className="mr-2 h-4 w-4" />Create disabled agent</Button>
              </form>
            </CardContent></Card>

            <Card><CardHeader><CardTitle>Publish a configuration version</CardTitle><CardDescription>Each call can later be audited against the exact version used. Booking, recording, and outbound tools remain off.</CardDescription></CardHeader><CardContent>
              <form className="grid gap-4 md:grid-cols-2" onSubmit={async (e) => { e.preventDefault(); const agent = agents.find((a) => a.id === configAgentId); if (!agent) return; await save("config", { ...configForm, agent_id: configAgentId, property_id: agent.property_id }); setConfigForm((f) => ({ ...f, version: f.version + 1, greeting: "" })); }}>
                <Field label="Agent"><select className="flex h-10 rounded-md border border-input bg-background px-3 text-sm" value={configAgentId} onChange={(e) => setConfigAgentId(e.target.value)} required><option value="">Select an agent</option>{propertyAgents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
                <Field label="Version"><Input type="number" min={1} value={configForm.version} onChange={(e) => setConfigForm({ ...configForm, version: Number(e.target.value) })} required /></Field>
                <Field label="Languages"><div className="flex min-h-10 flex-wrap gap-3 rounded-md border border-input px-3 py-2">{LANGUAGE_OPTIONS.map((l) => <label key={l.value} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={configForm.languages.includes(l.value)} onChange={(e) => setConfigForm({ ...configForm, languages: e.target.checked ? [...configForm.languages, l.value] : configForm.languages.filter((x) => x !== l.value) })} />{l.label}</label>)}</div></Field>
                <Field label="Fallback language"><select className="flex h-10 rounded-md border border-input bg-background px-3 text-sm" value={configForm.fallback_language} onChange={(e) => setConfigForm({ ...configForm, fallback_language: e.target.value })}>{LANGUAGE_OPTIONS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}</select></Field>
                <Field label="Voice identifier"><Input value={configForm.voice} onChange={(e) => setConfigForm({ ...configForm, voice: e.target.value })} placeholder="Set only after provider validation" /></Field>
                <Field label="Maximum call duration (seconds)"><Input type="number" min={60} max={3600} value={configForm.max_call_seconds} onChange={(e) => setConfigForm({ ...configForm, max_call_seconds: Number(e.target.value) })} /></Field>
                <div className="md:col-span-2"><Field label="Greeting"><Textarea value={configForm.greeting} onChange={(e) => setConfigForm({ ...configForm, greeting: e.target.value })} placeholder="Approved property greeting. Do not invent hotel policies here." rows={3} /></Field></div>
                <div className="flex items-center justify-between rounded-md border border-input px-3 py-2 md:col-span-2"><div><p className="text-sm font-medium">Enable in-stay guest service requests</p><p className="text-xs text-muted-foreground">Allows verified in-house callers to raise Housekeeping / Maintenance tickets via create_guest_service_request.</p></div><Switch checked={configForm.enable_guest_service_requests} onCheckedChange={(checked) => setConfigForm({ ...configForm, enable_guest_service_requests: checked })} /></div>
                <Button type="submit" disabled={saveMutation.isPending || !configAgentId || configForm.languages.length === 0}><Plus className="mr-2 h-4 w-4" />Publish version</Button>
              </form>
            </CardContent></Card>

            <Card><CardHeader><CardTitle>Configured agents</CardTitle></CardHeader><CardContent className="space-y-3">{agents.length === 0 ? <EmptyState>No logical agents are configured yet.</EmptyState> : agents.map((a) => <div key={a.id} className="flex flex-col gap-2 rounded-lg border border-border p-3 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-medium">{a.name}</p><p className="text-xs text-muted-foreground">{propertyName(a.property_id)} · {a.provider_key} · Config {a.active_config_id ? "published" : "missing"}</p></div><Badge variant={a.enabled ? "default" : "secondary"}>{a.enabled ? "Enabled" : "Disabled"}</Badge></div>)}</CardContent></Card>
          </TabsContent>}

          {canManage && <TabsContent value="numbers" className="space-y-5">
            <Card><CardHeader><CardTitle>Dedicated property number</CardTitle><CardDescription>The provider's destination DID is the only property-routing input. Activation requires a published agent configuration.</CardDescription></CardHeader><CardContent>
              <form className="grid gap-4 md:grid-cols-2" onSubmit={async (e) => { e.preventDefault(); await save("number", { ...numberForm, property_id: formPropertyId, agent_id: numberAgentId }); setNumberForm({ did_e164: "", provider_key: "exotel", provider_number_ref: "", active: false }); }}>
                <Field label="Property"><select className="flex h-10 rounded-md border border-input bg-background px-3 text-sm" value={formPropertyId} onChange={(e) => setFormPropertyId(e.target.value)} required>{properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
                <Field label="Agent"><select className="flex h-10 rounded-md border border-input bg-background px-3 text-sm" value={numberAgentId} onChange={(e) => setNumberAgentId(e.target.value)} required><option value="">Select an agent</option>{propertyAgents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
                <Field label="DID in international format"><Input value={numberForm.did_e164} onChange={(e) => setNumberForm({ ...numberForm, did_e164: e.target.value })} placeholder="+91…" required /></Field>
                <Field label="Provider"><select className="flex h-10 rounded-md border border-input bg-background px-3 text-sm" value={numberForm.provider_key} onChange={(e) => setNumberForm({ ...numberForm, provider_key: e.target.value })}><option value="exotel">Exotel (evaluation)</option><option value="openai-sip">OpenAI SIP (evaluation)</option><option value="verloop">Verloop (evaluation)</option></select></Field>
                <Field label="Provider number reference"><Input value={numberForm.provider_number_ref} onChange={(e) => setNumberForm({ ...numberForm, provider_number_ref: e.target.value })} placeholder="Provider ID, not a secret" /></Field>
                <div className="flex items-center justify-between rounded-md border border-input px-3 py-2"><div><p className="text-sm font-medium">Activate routing</p><p className="text-xs text-muted-foreground">No provider connection is created.</p></div><Switch checked={numberForm.active} onCheckedChange={(checked) => setNumberForm({ ...numberForm, active: checked })} /></div>
                <Button type="submit" disabled={saveMutation.isPending || !numberAgentId}><Plus className="mr-2 h-4 w-4" />Save number</Button>
              </form>
            </CardContent></Card>
            <Card><CardHeader><CardTitle>Mapped numbers</CardTitle></CardHeader><CardContent className="space-y-3">{(overview?.numbers ?? []).length === 0 ? <EmptyState>No phone numbers are mapped. An incoming unmapped number will fail safely.</EmptyState> : overview?.numbers.map((n) => <div key={n.id} className="flex flex-col gap-2 rounded-lg border border-border p-3 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-medium">{n.did_e164}</p><p className="text-xs text-muted-foreground">{propertyName(n.property_id)} · {n.provider_key} · Agent {n.agent_id}</p></div><Badge variant={n.active ? "default" : "secondary"}>{n.active ? "Active" : "Inactive"}</Badge></div>)}</CardContent></Card>
          </TabsContent>}

          {canManage && <TabsContent value="knowledge" className="space-y-5">
            <Card><CardHeader><CardTitle>Verified property knowledge</CardTitle><CardDescription>Add only owner-approved facts. Unverified drafts are never a production answer source.</CardDescription></CardHeader><CardContent>
              <form className="grid gap-4" onSubmit={async (e) => { e.preventDefault(); await save("knowledge", { ...knowledgeForm, property_id: formPropertyId }); setKnowledgeForm({ title: "", content: "", language: "en-IN", status: "draft" }); }}>
                <div className="grid gap-4 md:grid-cols-3"><Field label="Title"><Input value={knowledgeForm.title} onChange={(e) => setKnowledgeForm({ ...knowledgeForm, title: e.target.value })} required /></Field><Field label="Language"><select className="flex h-10 rounded-md border border-input bg-background px-3 text-sm" value={knowledgeForm.language} onChange={(e) => setKnowledgeForm({ ...knowledgeForm, language: e.target.value })}>{LANGUAGE_OPTIONS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}</select></Field><Field label="Status"><select className="flex h-10 rounded-md border border-input bg-background px-3 text-sm" value={knowledgeForm.status} onChange={(e) => setKnowledgeForm({ ...knowledgeForm, status: e.target.value as typeof knowledgeForm.status })}><option value="draft">Draft</option><option value="verified">Verified</option><option value="disabled">Disabled</option></select></Field></div>
                <Field label="Approved content"><Textarea value={knowledgeForm.content} onChange={(e) => setKnowledgeForm({ ...knowledgeForm, content: e.target.value })} placeholder="Verified property fact, policy, directions, or FAQ answer." rows={5} required /></Field>
                <Button type="submit" disabled={saveMutation.isPending || !formPropertyId}><Plus className="mr-2 h-4 w-4" />Save knowledge</Button>
              </form>
            </CardContent></Card>
            <Card><CardHeader><CardTitle>Knowledge library</CardTitle></CardHeader><CardContent className="space-y-3">{(overview?.knowledge ?? []).length === 0 ? <EmptyState>No property knowledge has been added.</EmptyState> : overview?.knowledge.map((k) => <div key={k.id} className="rounded-lg border border-border p-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="font-medium">{k.title}</p><div className="flex gap-2"><Badge variant="outline">{k.language}</Badge><Badge variant={k.status === "verified" ? "default" : "secondary"}>{k.status}</Badge></div></div><p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{k.content}</p><p className="mt-2 text-xs text-muted-foreground">{propertyName(k.property_id)} · Version {k.version}</p></div>)}</CardContent></Card>
          </TabsContent>}

          {canManage && <TabsContent value="transfers" className="space-y-5">
            <Card><CardHeader><CardTitle>Property-only transfer contacts</CardTitle><CardDescription>Only the selected property's reception and approved fallback contacts can be used.</CardDescription></CardHeader><CardContent>
              <form className="grid gap-4 md:grid-cols-2" onSubmit={async (e) => { e.preventDefault(); await save("contact", { ...contactForm, property_id: formPropertyId, active: true }); setContactForm({ label: "", destination_e164: "", priority: 1, is_fallback: false }); }}>
                <Field label="Contact label"><Input value={contactForm.label} onChange={(e) => setContactForm({ ...contactForm, label: e.target.value })} placeholder="Reception or approved escalation" required /></Field>
                <Field label="Destination number"><Input value={contactForm.destination_e164} onChange={(e) => setContactForm({ ...contactForm, destination_e164: e.target.value })} placeholder="+91…" required /></Field>
                <Field label="Priority"><Input type="number" min={1} max={20} value={contactForm.priority} onChange={(e) => setContactForm({ ...contactForm, priority: Number(e.target.value) })} /></Field>
                <div className="flex items-center justify-between rounded-md border border-input px-3 py-2"><div><p className="text-sm font-medium">After-hours / no-answer fallback</p><p className="text-xs text-muted-foreground">Use only with an approved destination.</p></div><Switch checked={contactForm.is_fallback} onCheckedChange={(checked) => setContactForm({ ...contactForm, is_fallback: checked })} /></div>
                <Button type="submit" disabled={saveMutation.isPending || !formPropertyId}><Plus className="mr-2 h-4 w-4" />Save transfer contact</Button>
              </form>
            </CardContent></Card>
            <Card><CardHeader><CardTitle>Transfer directory</CardTitle></CardHeader><CardContent className="space-y-3">{(overview?.contacts ?? []).length === 0 ? <EmptyState>No transfer contacts are configured. Human handoff is not enabled.</EmptyState> : overview?.contacts.map((c) => <div key={c.id} className="flex flex-col gap-2 rounded-lg border border-border p-3 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-medium">{c.label}</p><p className="text-xs text-muted-foreground">{propertyName(c.property_id)} · {c.destination_e164} · Priority {c.priority}</p></div><Badge variant={c.active ? "default" : "secondary"}>{c.is_fallback ? "Fallback" : "Transfer"}</Badge></div>)}</CardContent></Card>
          </TabsContent>}

          <TabsContent value="calls" className="space-y-5">
            <Card><CardHeader><CardTitle>Property-scoped call history</CardTitle><CardDescription>Caller details are masked. Sensitive artifacts and raw numbers have separate access controls.</CardDescription></CardHeader><CardContent>{(overview?.calls ?? []).length === 0 ? <EmptyState>No calls have been recorded. This is expected while live telephony is disabled.</EmptyState> : <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b border-border text-left text-muted-foreground"><th className="p-3">Started</th><th className="p-3">Property</th><th className="p-3">Direction</th><th className="p-3">Caller</th><th className="p-3">Language</th><th className="p-3">Status</th><th className="p-3">Resolution</th><th className="p-3 text-right">Details</th></tr></thead><tbody>{overview?.calls.map((c) => <tr key={c.id} className="border-b border-border/60"><td className="p-3 whitespace-nowrap">{new Date(c.started_at).toLocaleString()}</td><td className="p-3">{propertyName(c.property_id)}</td><td className="p-3 capitalize">{c.direction}</td><td className="p-3">{c.caller_masked ?? "Unavailable"}</td><td className="p-3">{c.detected_language ?? "—"}</td><td className="p-3"><Badge variant="outline">{c.status}</Badge></td><td className="p-3">{c.resolution ?? "—"}</td><td className="p-3 text-right"><Button type="button" variant="outline" size="sm" onClick={() => setSelectedCallId(c.id)}><Eye className="mr-1.5 h-3.5 w-3.5" />View</Button></td></tr>)}</tbody></table></div>}</CardContent></Card>
          </TabsContent>

          {canManage && <TabsContent value="test" className="space-y-5">
            <Card>
              <CardHeader>
                <CardTitle>Step 1 — Interactive Call Sandbox (Inbound Simulation)</CardTitle>
                <CardDescription>Simulate a full inbound call lifecycle against the webhook & tool engine without live telephony credits.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {(overview?.numbers ?? []).length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-muted-foreground">Quick-select DID:</span>
                    {overview?.numbers.map((n) => (
                      <Button key={n.id} type="button" variant="outline" size="sm" onClick={() => setSandboxForm((f) => ({ ...f, did_e164: n.did_e164, provider_key: n.provider_key }))}>
                        {propertyName(n.property_id)} ({n.did_e164})
                      </Button>
                    ))}
                  </div>
                )}
                <form className="grid gap-4 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); simulateCallMutation.mutate(sandboxForm); }}>
                  <Field label="Destination DID"><Input value={sandboxForm.did_e164} onChange={(e) => setSandboxForm({ ...sandboxForm, did_e164: e.target.value })} placeholder="+91…" required /></Field>
                  <Field label="Caller Phone"><Input value={sandboxForm.from_phone} onChange={(e) => setSandboxForm({ ...sandboxForm, from_phone: e.target.value })} placeholder="+919876543210" /></Field>
                  <Field label="Provider"><select className="flex h-10 rounded-md border border-input bg-background px-3 text-sm" value={sandboxForm.provider_key} onChange={(e) => setSandboxForm({ ...sandboxForm, provider_key: e.target.value })}><option value="exotel">Exotel</option><option value="openai-sip">OpenAI SIP</option><option value="verloop">Verloop</option></select></Field>
                  <div className="flex flex-wrap gap-2 md:col-span-3">
                    <Button type="submit" disabled={simulateCallMutation.isPending}><PhoneCall className="mr-2 h-4 w-4" />{simulateCallMutation.isPending ? "Ringing…" : "Simulate Ring"}</Button>
                    {activeSession && (
                      <Button type="button" variant="destructive" disabled={endCallMutation.isPending} onClick={() => endCallMutation.mutate()}>
                        <PhoneOff className="mr-2 h-4 w-4" />{endCallMutation.isPending ? "Ending…" : "End Call"}
                      </Button>
                    )}
                  </div>
                </form>

                {sandboxError && (
                  <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm">
                    <p className="font-medium text-destructive">Fail-closed refusal: {sandboxError}</p>
                    <p className="mt-1 text-muted-foreground">No session was opened and no property fallback was used.</p>
                  </div>
                )}

                {activeSession && (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-4 text-sm space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold text-foreground">Active Test Session</p>
                      <Badge variant="default">In Progress</Badge>
                    </div>
                    <div className="grid gap-2 md:grid-cols-2 text-xs">
                      <p><span className="text-muted-foreground">Session ID:</span> <span className="font-mono">{activeSession.callId}</span></p>
                      <p><span className="text-muted-foreground">Provider Call ID:</span> <span className="font-mono">{activeSession.providerCallId}</span></p>
                      <p><span className="text-muted-foreground">Property:</span> {activeSession.route.propertyName}</p>
                      <p><span className="text-muted-foreground">Agent:</span> {activeSession.route.agentName}</p>
                      <p><span className="text-muted-foreground">DID:</span> {activeSession.route.did}</p>
                      <p><span className="text-muted-foreground">Config ID:</span> <span className="font-mono">{activeSession.route.configId}</span></p>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {activeSession && (
              <Card>
                <CardHeader>
                  <CardTitle>Step 2 — Tool Execution Playground</CardTitle>
                  <CardDescription>All tools execute strictly against {activeSession.route.propertyName} derived from the verified call session.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" size="sm" disabled={toolMutation.isPending} onClick={() => toolMutation.mutate({ callSessionId: activeSession.callId, toolName: "get_property_info" })}>
                      <Play className="mr-1.5 h-3.5 w-3.5" />Property Info
                    </Button>
                    <Button type="button" variant="outline" size="sm" disabled={toolMutation.isPending} onClick={() => toolMutation.mutate({ callSessionId: activeSession.callId, toolName: "get_room_types" })}>
                      <Play className="mr-1.5 h-3.5 w-3.5" />Room Types
                    </Button>
                  </div>

                  <div className="grid gap-4 md:grid-cols-2">
                    <div className="space-y-3 rounded-lg border border-border p-3">
                      <p className="text-sm font-medium">Live Availability & Rates</p>
                      <div className="grid gap-2 sm:grid-cols-3">
                        <Field label="Check-in"><Input type="date" value={toolAvailForm.checkIn} onChange={(e) => setToolAvailForm({ ...toolAvailForm, checkIn: e.target.value })} /></Field>
                        <Field label="Check-out"><Input type="date" value={toolAvailForm.checkOut} onChange={(e) => setToolAvailForm({ ...toolAvailForm, checkOut: e.target.value })} /></Field>
                        <Field label="Guests"><Input type="number" min={1} max={10} value={toolAvailForm.guests} onChange={(e) => setToolAvailForm({ ...toolAvailForm, guests: Number(e.target.value) })} /></Field>
                      </div>
                      <Button type="button" size="sm" disabled={toolMutation.isPending || !toolAvailForm.checkIn || !toolAvailForm.checkOut} onClick={() => toolMutation.mutate({ callSessionId: activeSession.callId, toolName: "check_availability", toolArgs: toolAvailForm })}>
                        Check Availability
                      </Button>
                    </div>

                    <div className="space-y-3 rounded-lg border border-border p-3">
                      <p className="text-sm font-medium">Verified Booking Lookup</p>
                      <div className="grid gap-2 sm:grid-cols-3">
                        <Field label="Booking Ref"><Input value={toolBookingForm.bookingRef} onChange={(e) => setToolBookingForm({ ...toolBookingForm, bookingRef: e.target.value })} placeholder="HEXB-…" /></Field>
                        <Field label="Guest Phone"><Input value={toolBookingForm.guestPhone} onChange={(e) => setToolBookingForm({ ...toolBookingForm, guestPhone: e.target.value })} placeholder="Last 4–10 digits" /></Field>
                        <Field label="Check-in Date"><Input type="date" value={toolBookingForm.checkInDate} onChange={(e) => setToolBookingForm({ ...toolBookingForm, checkInDate: e.target.value })} /></Field>
                      </div>
                      <Button type="button" size="sm" disabled={toolMutation.isPending} onClick={() => toolMutation.mutate({ callSessionId: activeSession.callId, toolName: "search_booking", toolArgs: toolBookingForm })}>
                        Lookup Booking
                      </Button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-end gap-2 rounded-lg border border-border p-3">
                    <div className="min-w-[200px] flex-1"><Field label="Transfer Department (optional)"><Input value={toolTransferDept} onChange={(e) => setToolTransferDept(e.target.value)} placeholder="e.g. Reception" /></Field></div>
                    <Button type="button" size="sm" variant="secondary" disabled={toolMutation.isPending} onClick={() => toolMutation.mutate({ callSessionId: activeSession.callId, toolName: "get_transfer_target", toolArgs: { department: toolTransferDept || undefined } })}>
                      Get Transfer Target
                    </Button>
                  </div>

                  {toolResult && (
                    <div className="rounded-lg border border-border bg-muted/40 p-3">
                      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Tool Response: {toolResult.toolName}</p>
                      <pre className="max-h-72 overflow-auto text-xs">{JSON.stringify(toolResult.result, null, 2)}</pre>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            <Card><CardHeader><CardTitle>Quick DID & availability preview</CardTitle><CardDescription>This uses the same live HEOS availability and rate engine as the booking website without creating a call session.</CardDescription></CardHeader><CardContent>
              <form className="grid gap-4 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); previewMutation.mutate(testForm); }}>
                <Field label="Destination DID"><Input value={testForm.did_e164} onChange={(e) => setTestForm({ ...testForm, did_e164: e.target.value })} placeholder="+91…" required /></Field>
                <Field label="Check-in"><Input type="date" value={testForm.check_in} onChange={(e) => setTestForm({ ...testForm, check_in: e.target.value })} required /></Field>
                <Field label="Check-out"><Input type="date" value={testForm.check_out} onChange={(e) => setTestForm({ ...testForm, check_out: e.target.value })} required /></Field>
                <Button type="submit" disabled={previewMutation.isPending}><TestTube2 className="mr-2 h-4 w-4" />{previewMutation.isPending ? "Testing…" : "Run simulated test"}</Button>
                <Button type="button" variant="outline" onClick={() => { setTestForm({ did_e164: "", check_in: "", check_out: "" }); previewMutation.reset(); }}><RefreshCw className="mr-2 h-4 w-4" />Reset</Button>
              </form>
            </CardContent></Card>
            {previewMutation.data && <Card><CardHeader><CardTitle>Test result</CardTitle></CardHeader><CardContent>{!previewMutation.data.ok ? <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm"><p className="font-medium text-destructive">Routing refused: {previewMutation.data.code}</p><p className="mt-1 text-muted-foreground">No property fallback was used and no availability was queried.</p></div> : <div className="space-y-4"><div className="grid gap-3 rounded-lg border border-border p-4 text-sm md:grid-cols-2"><p><span className="text-muted-foreground">Property:</span> {previewMutation.data.route.propertyName}</p><p><span className="text-muted-foreground">Agent:</span> {previewMutation.data.route.agentName}</p><p><span className="text-muted-foreground">DID:</span> {previewMutation.data.route.did}</p><p><span className="text-muted-foreground">Configuration:</span> {previewMutation.data.route.configId}</p></div><div className="space-y-3">{previewMutation.data.availability.results.map((r) => <div key={r.room_type_key} className="flex flex-col gap-2 rounded-lg border border-border p-3 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-medium">{r.type}</p><p className="text-xs text-muted-foreground">{r.available} of {r.total_rooms} available · {r.nights} night{r.nights === 1 ? "" : "s"}</p></div><p className="font-medium">₹{r.total.toLocaleString("en-IN")} <span className="text-xs font-normal text-muted-foreground">incl. taxes</span></p></div>)}</div></div>}</CardContent></Card>}
          </TabsContent>}
        </Tabs>

        <Dialog open={Boolean(selectedCallId)} onOpenChange={(open) => { if (!open) setSelectedCallId(null); }}>
          <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Voice Call Details</DialogTitle>
              <DialogDescription>Property-scoped audit record, transfer logs, and simulated/live tool actions.</DialogDescription>
            </DialogHeader>
            {callDetailsQuery.isLoading ? (
              <p className="py-4 text-sm text-muted-foreground">Loading call details…</p>
            ) : callDetailsQuery.isError ? (
              <p className="py-4 text-sm text-destructive">{callDetailsQuery.error instanceof Error ? callDetailsQuery.error.message : "Could not load call details."}</p>
            ) : callDetailsQuery.data ? (
              <div className="space-y-4 text-sm">
                <div className="grid gap-3 rounded-lg border border-border p-4 md:grid-cols-2">
                  <p><span className="text-muted-foreground">Session ID:</span> <span className="font-mono text-xs">{callDetailsQuery.data.call.id}</span></p>
                  <p><span className="text-muted-foreground">Property:</span> {callDetailsQuery.data.propertyName}</p>
                  <p><span className="text-muted-foreground">Agent:</span> {callDetailsQuery.data.agentName ?? "—"}</p>
                  <p><span className="text-muted-foreground">Provider Call ID:</span> <span className="font-mono text-xs">{callDetailsQuery.data.call.provider_call_id ?? "—"}</span></p>
                  <p><span className="text-muted-foreground">Direction:</span> <span className="capitalize">{callDetailsQuery.data.call.direction}</span></p>
                  <p><span className="text-muted-foreground">Status:</span> <Badge variant="outline">{callDetailsQuery.data.call.status}</Badge></p>
                  <p><span className="text-muted-foreground">Duration:</span> {formatDuration(callDetailsQuery.data.call.duration_seconds)}</p>
                  <p><span className="text-muted-foreground">Resolution:</span> {callDetailsQuery.data.call.resolution ?? "—"}</p>
                  <p><span className="text-muted-foreground">Caller (Masked):</span> {callDetailsQuery.data.call.caller_masked ?? "Unavailable"}</p>
                </div>

                <div className="space-y-2">
                  <p className="font-medium">Transfer Logs ({callDetailsQuery.data.transferLogs.length})</p>
                  {callDetailsQuery.data.transferLogs.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No transfer attempts recorded for this call.</p>
                  ) : (
                    <div className="space-y-2">
                      {callDetailsQuery.data.transferLogs.map((t: any) => (
                        <div key={t.id} className="flex items-center justify-between rounded-md border border-border p-2.5 text-xs">
                          <span>Status: <span className="font-medium">{t.status}</span></span>
                          <span className="text-muted-foreground">{new Date(t.created_at).toLocaleString()}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <p className="font-medium">Tool Actions ({callDetailsQuery.data.actions.length})</p>
                  {callDetailsQuery.data.actions.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No tool actions recorded for this call.</p>
                  ) : (
                    <div className="space-y-2">
                      {callDetailsQuery.data.actions.map((a: any) => (
                        <div key={a.id} className="rounded-md border border-border p-2.5 text-xs space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="font-medium">{a.action_type}</span>
                            <Badge variant="secondary">{a.status}</Badge>
                          </div>
                          {a.payload && <pre className="overflow-x-auto text-[11px] text-muted-foreground">{JSON.stringify(a.payload)}</pre>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : null}
          </DialogContent>
        </Dialog>
      </div>
    </PermissionGate>
  );
}
