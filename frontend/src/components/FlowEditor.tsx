import { useCallback, useEffect, useRef, useState } from 'react';
import { DarkSelect } from './DarkSelect';
import { api } from '../api';
import {
  ReactFlow,
  Background,
  Controls,
  addEdge,
  useNodesState,
  useEdgesState,
  type Connection,
  type Edge,
  type Node,
  type ReactFlowInstance,
  Handle,
  Position,
} from '@xyflow/react';
import { ChevronLeft, MessageSquare, Clock, Plus, Zap, GitBranch, Tag, Upload, Rocket, Save, Trash2, X } from 'lucide-react';
import { MobileBottomSheet, SheetGroup, SheetRow } from './MobileBottomSheet';
import OverlayScrollbar from './OverlayScrollbar';

/** True while the app is in light mode (App sets <html data-theme="light|dark">). */
function useLightMode(): boolean {
  const read = () => document.documentElement.dataset.theme === 'light';
  const [light, setLight] = useState(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setLight(read()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return light;
}

interface FlowEditorProps {
  flowId: number;
  onBack: () => void;
}

interface FlowButton {
  id: string;
  title: string;
  url?: string;
}

interface QuickReply {
  id: string;
  title: string;
}

/** One name per step, used by the top bar, the phone menu, the cards and the edit panel. */
const STEP_NAMES = {
  message: 'Send message',
  delay: 'Wait',
  condition: 'Check tag',
  action: 'Add tag',
} as const;

/** The name of a step already in the flow. Older flows can hold an action that sets the stage. */
function stepName(type: string | undefined, data: Record<string, unknown>): string {
  if (type === 'action' && data.action === 'set_stage') return 'Set stage';
  return STEP_NAMES[type as keyof typeof STEP_NAMES] ?? 'Trigger';
}

function TriggerNode({ data }: { data: Record<string, unknown> }) {
  return (
    <div className="bg-[#141416] border-2 border-zinc-500 rounded-xl p-3 min-w-[210px] shadow-lg">
      <div className="flex items-center gap-2 text-zinc-300 text-xs font-semibold uppercase">
        <Zap className="w-3.5 h-3.5" /> Trigger
      </div>
      <div className="text-sm font-medium text-white mt-1">
        {String(data.triggerType || 'comment')}
      </div>
      {Boolean(data.keyword) && (
        <div className="mt-1 inline-block bg-[#262629] text-zinc-200 text-xs px-2 py-0.5 rounded">
          Keyword: {String(data.keyword)}
        </div>
      )}
      <Handle type="source" position={Position.Right} id="next" className="!bg-white max-md:!bg-zinc-400" />
    </div>
  );
}

function MessageNode({ data }: { data: Record<string, unknown> }) {
  const buttons = (data.buttons as FlowButton[]) || [];
  const quickReplies = (data.quickReplies as QuickReply[]) || [];
  return (
    <div className="bg-[#141416] border-2 border-emerald-500/70 rounded-xl p-3 min-w-[230px] max-w-[260px] shadow-lg">
      <Handle type="target" position={Position.Left} className="!bg-emerald-400" />
      <div className="flex items-center gap-2 text-emerald-400 text-xs font-semibold uppercase">
        <MessageSquare className="w-3.5 h-3.5" /> {STEP_NAMES.message}
      </div>
      <div className="text-xs text-zinc-200 mt-1.5 line-clamp-3">
        {String(data.text || 'Write your DM message...')}
      </div>
      {buttons.length > 0 && (
        <div className="mt-2 space-y-1">
          {buttons.map((b, i) => (
            <div
              key={i}
              className="text-center text-xs bg-[#1c1c1f] border border-[#262629] text-zinc-200 py-1 rounded"
            >
              {b.title}
            </div>
          ))}
        </div>
      )}
      {quickReplies.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {quickReplies.map((qr, i) => (
            <span key={i} className="text-[10px] bg-[#262629] text-emerald-300 px-2 py-0.5 rounded-full">
              {qr.title}
            </span>
          ))}
        </div>
      )}
      <Handle type="source" position={Position.Right} id="next" className="!bg-emerald-400" />
    </div>
  );
}

function DelayNode({ data }: { data: Record<string, unknown> }) {
  return (
    <div className="bg-[#141416] border-2 border-amber-500/70 rounded-xl p-3 min-w-[180px] shadow-lg">
      <Handle type="target" position={Position.Left} className="!bg-amber-400" />
      <div className="flex items-center gap-2 text-amber-400 text-xs font-semibold uppercase">
        <Clock className="w-3.5 h-3.5" /> {STEP_NAMES.delay}
      </div>
      <div className="text-sm text-zinc-200 mt-1">{Number(data.seconds || 60)} seconds</div>
      <Handle type="source" position={Position.Right} id="next" className="!bg-amber-400" />
    </div>
  );
}

function ActionNode({ data }: { data: Record<string, unknown> }) {
  return (
    <div className="bg-[#141416] border-2 border-purple-500/70 rounded-xl p-3 min-w-[180px] shadow-lg">
      <Handle type="target" position={Position.Left} className="!bg-purple-400" />
      <div className="flex items-center gap-2 text-purple-400 text-xs font-semibold uppercase">
        <Tag className="w-3.5 h-3.5" /> {stepName('action', data)}
      </div>
      <div className="text-xs text-zinc-200 mt-1">
        {data.action === 'set_stage' ? 'Stage' : 'Tag'}: {String(data.value || 'vip')}
      </div>
      <Handle type="source" position={Position.Right} id="next" className="!bg-purple-400" />
    </div>
  );
}

function ConditionNode({ data }: { data: Record<string, unknown> }) {
  return (
    <div className="bg-[#141416] border-2 border-cyan-500/70 rounded-xl p-3 min-w-[190px] shadow-lg">
      <Handle type="target" position={Position.Left} className="!bg-cyan-400" />
      <div className="flex items-center gap-2 text-cyan-400 text-xs font-semibold uppercase">
        <GitBranch className="w-3.5 h-3.5" /> {STEP_NAMES.condition}
      </div>
      <div className="text-xs text-zinc-200 mt-1">Has tag: {String(data.tag || 'vip')}</div>
      <Handle
        type="source"
        position={Position.Right}
        id="yes"
        style={{ top: '35%' }}
        className="!bg-emerald-400"
      />
      <Handle
        type="source"
        position={Position.Right}
        id="no"
        style={{ top: '70%' }}
        className="!bg-rose-400"
      />
    </div>
  );
}

const nodeTypes = {
  trigger: TriggerNode,
  message: MessageNode,
  delay: DelayNode,
  action: ActionNode,
  condition: ConditionNode,
};

export function FlowEditor({ flowId, onBack }: FlowEditorProps) {
  const lightMode = useLightMode();
  const [name, setName] = useState('');
  const savedName = useRef<string | null>(null); // the name as last saved (null until loaded)
  const [nameState, setNameState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [triggerType, setTriggerType] = useState('comment');
  const [keyword, setKeyword] = useState('');
  const [mediaId, setMediaId] = useState('');
  const [publicRepliesText, setPublicRepliesText] = useState('');
  const [status, setStatus] = useState('draft');
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [publishedSnapshot, setPublishedSnapshot] = useState<string | null>(null);
  const [rfInstance, setRfInstance] = useState<ReactFlowInstance | null>(null);
  const [graphLoaded, setGraphLoaded] = useState(false);

  const buildSnapshot = useCallback(
    (
      _snapName: string, // not compared: the name saves by itself
      snapTrigger: string,
      snapKw: string,
      snapMedia: string,
      snapReplies: string,
      snapNodes: Node[],
      snapEdges: Edge[]
    ) =>
      JSON.stringify({
        triggerType: snapTrigger,
        keyword: snapKw,
        mediaId: snapMedia,
        publicRepliesText: snapReplies,
        nodes: snapNodes.map((n) => ({
          id: n.id,
          type: n.type,
          position: n.position,
          data: n.data,
        })),
        edges: snapEdges.map((e) => ({
          id: e.id,
          source: e.source,
          sourceHandle: e.sourceHandle ?? null,
          target: e.target,
        })),
      }),
    []
  );

  useEffect(() => {
    api(`/api/flows/${flowId}`)
      .then((r) => r.json())
      .then((d) => {
        const loadedName = d.name || '';
        const loadedTrigger = d.trigger_type || 'comment';
        const loadedKw = d.keyword || '';
        const loadedMedia = d.media_id || '';
        const loadedReplies = ((d.public_replies as string[]) || []).join('\n');
        const g = d.draft_graph || {};
        const loadedNodes: Node[] = g.nodes || [];
        const loadedEdges: Edge[] = g.edges || [];

        setName(loadedName);
        savedName.current = loadedName;
        setTriggerType(loadedTrigger);
        setKeyword(loadedKw);
        setMediaId(loadedMedia);
        setPublicRepliesText(loadedReplies);
        setStatus(d.status);
        setNodes(loadedNodes);
        setEdges(loadedEdges);
        setGraphLoaded(true);

        if (d.status === 'published') {
          const pg = d.published_graph || {};
          setPublishedSnapshot(
            buildSnapshot(
              loadedName,
              loadedTrigger,
              loadedKw,
              loadedMedia,
              loadedReplies,
              pg.nodes || [],
              pg.edges || []
            )
          );
        } else {
          setPublishedSnapshot(null);
        }
      });
  }, [flowId, setNodes, setEdges, buildSnapshot]);

  useEffect(() => {
    if (!rfInstance || !graphLoaded) return;
    const raf = requestAnimationFrame(() => {
      void rfInstance.fitView({ padding: 0.2, duration: 200 });
    });
    return () => cancelAnimationFrame(raf);
  }, [rfInstance, graphLoaded]);

  const currentSnapshot = buildSnapshot(
    name,
    triggerType,
    keyword,
    mediaId,
    publicRepliesText,
    nodes,
    edges
  );
  const hasUnpublishedChanges = status !== 'published' || currentSnapshot !== publishedSnapshot;

  const onConnect = useCallback(
    (params: Connection) => setEdges((eds) => addEdge(params, eds)),
    [setEdges]
  );

  const selectedNode = nodes.find((n) => n.id === selectedNodeId);

  const updateSelectedNodeData = (patch: Record<string, unknown>) => {
    if (!selectedNodeId) return;
    setNodes((nds) =>
      nds.map((n) => (n.id === selectedNodeId ? { ...n, data: { ...n.data, ...patch } } : n))
    );
  };

  const deleteSelectedNode = () => {
    if (!selectedNodeId) return;
    const target = nodes.find((n) => n.id === selectedNodeId);
    if (!target || target.type === 'trigger') return;
    setNodes((nds) => nds.filter((n) => n.id !== selectedNodeId));
    setEdges((eds) =>
      eds.filter((e) => e.source !== selectedNodeId && e.target !== selectedNodeId)
    );
    setSelectedNodeId(null);
  };

  const addNode = (type: string) => {
    const id = `${type}-${Date.now()}`;
    const defaults: Record<string, Record<string, unknown>> = {
      message: { text: 'New DM message...', buttons: [], quickReplies: [] },
      delay: { seconds: 60 },
      action: { action: 'add_tag', value: 'engaged' },
      condition: { tag: 'vip' },
    };
    const rightEdge = (n: Node) => n.position.x + (n.measured?.width ?? 260);
    const bottomEdge = (n: Node) => n.position.y + (n.measured?.height ?? 120);
    // The new step follows the open card, or the furthest one when none is open.
    const last =
      selectedNode ??
      nodes.reduce<Node | null>((a, n) => (!a || rightEdge(n) > rightEdge(a) ? n : a), null);
    // Join it to that card's first free way out. If all are taken it stays loose, so a path
    // that already works never changes by accident.
    const waysOut = last?.type === 'condition' ? ['yes', 'no'] : ['next'];
    const freeWay = waysOut.find(
      (way) => !edges.some((e) => e.source === last?.id && (e.sourceHandle || 'next') === way)
    );

    // Right of that card, moved down past anything already there.
    const position = last ? { x: rightEdge(last) + 80, y: last.position.y } : { x: 0, y: 100 };
    const gap = 30;
    for (;;) {
      const inTheWay = nodes.filter(
        (n) =>
          n.position.x < position.x + 260 + gap &&
          rightEdge(n) + gap > position.x &&
          n.position.y < position.y + 120 + gap &&
          bottomEdge(n) + gap > position.y
      );
      if (inTheWay.length === 0) break;
      position.y = Math.max(...inTheWay.map(bottomEdge)) + gap;
    }

    setNodes((nds) => [...nds, { id, type, position, data: defaults[type] || {} }]);
    if (last && freeWay) {
      setEdges((eds) =>
        addEdge({ source: last.id, sourceHandle: freeWay, target: id, targetHandle: null }, eds)
      );
    }
    // Keep working from the new step, so the next one follows it.
    if (selectedNode) setSelectedNodeId(id);
    // Once it is drawn, move the view to it. Computers show the whole flow and never zoom in;
    // a phone would shrink a long flow to dots, so it shows the new step and the one before.
    window.setTimeout(() => {
      if (!rfInstance) return;
      void rfInstance.fitView(
        window.innerWidth < 768
          ? { padding: 0.15, duration: 300, maxZoom: 1, nodes: last ? [{ id: last.id }, { id }] : [{ id }] }
          : { padding: 0.2, duration: 300, maxZoom: rfInstance.getZoom() },
      );
    }, 120);
  };

  // Renaming saves by itself: shortly after typing stops, or at once on Enter / leaving the box.
  const saveName = useCallback(
    async (value: string) => {
      const trimmed = value.trim();
      if (!trimmed || savedName.current === null || trimmed === savedName.current) return;
      setNameState('saving');
      const res = await api(`/api/flows/${flowId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      });
      if (!res.ok) {
        setNameState('error');
        return;
      }
      savedName.current = trimmed;
      setNameState('saved');
      setTimeout(() => setNameState((s) => (s === 'saved' ? 'idle' : s)), 1500);
    },
    [flowId],
  );

  useEffect(() => {
    if (savedName.current === null) return;
    const t = setTimeout(() => void saveName(name), 800);
    return () => clearTimeout(t);
  }, [name, saveName]);

  const handleSave = async () => {
    setSaving(true);
    const publicReplies = publicRepliesText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    await api(`/api/flows/${flowId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        trigger_type: triggerType,
        keyword,
        media_id: mediaId || null,
        public_replies: publicReplies,
        draft_graph: { nodes, edges },
      }),
    });
    setSaving(false);
  };

  const handlePublish = async () => {
    if (!hasUnpublishedChanges) return;
    await handleSave();
    await api(`/api/flows/${flowId}/publish`, { method: 'POST' });
    setStatus('published');
    setPublishedSnapshot(currentSnapshot);
  };

  const handleCloudinaryUpload = async (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    const res = await api('/api/media/upload', { method: 'POST', body: formData });
    if (res.ok) {
      const data = await res.json();
      updateSelectedNodeData({ mediaUrl: data.url, mediaType: data.media_type });
    }
  };

  const currentButtons = (selectedNode?.data.buttons as FlowButton[]) || [];
  const currentQuickReplies = (selectedNode?.data.quickReplies as QuickReply[]) || [];

  return (
    <div className="flex flex-col h-dvh bg-[#0a0a0a] p-1.5 gap-1.5 overflow-hidden">
      <div className="flex flex-row items-center justify-between gap-2 px-3 py-2.5 md:px-4 md:py-3 bg-[#141416] border border-[#262629] rounded-xl shrink-0">
        <div className="flex items-center gap-2 md:gap-3 min-w-0 max-md:flex-1">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to automations"
            className="md:hidden shrink-0 w-9 h-9 rounded-full inline-flex items-center justify-center bg-white/[0.06] border border-white/[0.08] text-zinc-200 apple-press"
          >
            <ChevronLeft className="w-5 h-5 -ml-0.5" />
          </button>
          <button
            onClick={onBack}
            className="max-md:hidden shrink-0 text-xs px-3 py-1.5 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] text-zinc-300 apple-press"
          >
            ← Back
          </button>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => {
              if (!name.trim() && savedName.current) setName(savedName.current); // never leave it empty
              else void saveName(name);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            maxLength={256}
            aria-label="Automation name"
            className="min-w-0 flex-1 md:flex-initial bg-transparent font-semibold text-base md:text-sm text-white border-b border-transparent focus:border-zinc-500 outline-none"
          />
          {nameState !== 'idle' && (
            <span
              className={`shrink-0 text-[11px] ${nameState === 'error' ? 'text-rose-400' : 'text-zinc-500'}`}
              aria-live="polite"
            >
              {nameState === 'saving' ? 'Saving…' : nameState === 'saved' ? 'Saved' : "Couldn't save name"}
            </span>
          )}
          <span className="max-md:hidden shrink-0 text-xs px-2 py-0.5 rounded-full bg-[#262629] text-zinc-300 uppercase">
            {status}
          </span>
        </div>
        <div className="shrink-0 flex items-center gap-1.5 md:gap-2">
          <button
            onClick={() => addNode('message')}
            className="max-md:hidden shrink-0 text-xs px-3 py-1.5 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] text-emerald-400 apple-press"
          >
            + {STEP_NAMES.message}
          </button>
          <button
            onClick={() => addNode('delay')}
            className="max-md:hidden shrink-0 text-xs px-3 py-1.5 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] text-amber-400 apple-press"
          >
            + {STEP_NAMES.delay}
          </button>
          <button
            onClick={() => addNode('condition')}
            className="max-md:hidden shrink-0 text-xs px-3 py-1.5 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] text-cyan-400 apple-press"
          >
            + {STEP_NAMES.condition}
          </button>
          <button
            onClick={() => addNode('action')}
            className="max-md:hidden shrink-0 text-xs px-3 py-1.5 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] text-purple-400 apple-press"
          >
            + {STEP_NAMES.action}
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="max-md:hidden shrink-0 flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] text-white apple-press"
          >
            <Save className="w-3.5 h-3.5" /> {saving ? 'Saving...' : 'Save draft'}
          </button>
          <button
            onClick={handlePublish}
            disabled={!hasUnpublishedChanges}
            className={`shrink-0 min-h-[36px] md:min-h-0 flex items-center gap-1.5 text-xs px-4 py-1.5 rounded-full md:rounded-lg apple-press ${
              hasUnpublishedChanges
                ? 'bg-white hover:bg-zinc-200 text-[#0a0a0a] font-semibold cursor-pointer'
                : 'bg-[#1c1c1f] text-zinc-500 border border-[#262629] cursor-not-allowed'
            }`}
          >
            <Rocket className="w-3.5 h-3.5" /> {hasUnpublishedChanges ? 'Publish' : 'Published'}
          </button>
        </div>
      </div>

      <div className="relative flex flex-1 min-h-0 gap-1.5 overflow-hidden">
        <div className="relative flex-1 min-w-0 bg-[#0a0a0a] border border-[#262629] rounded-xl overflow-hidden max-md:[&_.react-flow\_\_handle]:!w-5 max-md:[&_.react-flow\_\_handle]:!h-5">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onInit={setRfInstance}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={(e, node) => {
              // Phones: a tapped dot joins steps. Opening the panel would cover the next dot.
              if (window.innerWidth < 768 && (e.target as Element).closest('.react-flow__handle')) return;
              setSelectedNodeId(node.id);
            }}
            onPaneClick={() => setSelectedNodeId(null)}
            nodeTypes={nodeTypes}
            fitView
            fitViewOptions={{ padding: 0.2 }}
            minZoom={0.2}
            maxZoom={2}
            colorMode={lightMode ? 'light' : 'dark'}
          >
            <Background color={lightMode ? '#d4d4d8' : '#262629'} gap={20} />
            <Controls />
          </ReactFlow>
          {/* A tapped line can be removed here: phones have no Backspace key to do it. */}
          {edges.some((e) => e.selected) && (
            <button
              type="button"
              onClick={() => setEdges((eds) => eds.filter((e) => !e.selected))}
              className="apple-press absolute top-3 left-1/2 -translate-x-1/2 z-10 h-10 px-4 inline-flex items-center gap-1.5 rounded-full text-sm whitespace-nowrap bg-[#1c1c1f] border border-[#262629] text-white shadow-lg"
            >
              <Trash2 className="w-4 h-4 text-rose-400" /> Remove connection
            </button>
          )}
          {/* Phones: the top bar has no room for these, and the thumb reaches here. */}
          <div className="md:hidden absolute right-3 bottom-9 z-10 flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving}
              className="apple-press h-11 px-4 inline-flex items-center gap-1.5 rounded-full text-sm bg-[#1c1c1f] border border-[#262629] text-white shadow-lg"
            >
              <Save className="w-4 h-4" /> {saving ? 'Saving…' : 'Save draft'}
            </button>
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              aria-haspopup="dialog"
              className="apple-press h-11 pl-3.5 pr-4 inline-flex items-center gap-1.5 rounded-full text-sm font-semibold bg-white text-[#0a0a0a] shadow-lg"
            >
              <Plus className="w-4 h-4" /> Add step
            </button>
          </div>
          <MobileBottomSheet open={addOpen} onClose={() => setAddOpen(false)}>
            <div className="px-2 pt-1 pb-2">
              <SheetGroup title="Add a step">
                {(
                  [
                    ['message', <MessageSquare className="w-[18px] h-[18px] text-emerald-400" />],
                    ['delay', <Clock className="w-[18px] h-[18px] text-amber-400" />],
                    ['condition', <GitBranch className="w-[18px] h-[18px] text-cyan-400" />],
                    ['action', <Tag className="w-[18px] h-[18px] text-purple-400" />],
                  ] as const
                ).map(([type, icon]) => (
                  <SheetRow
                    key={type}
                    icon={icon}
                    label={STEP_NAMES[type]}
                    onClick={() => {
                      setAddOpen(false);
                      addNode(type);
                    }}
                  />
                ))}
              </SheetGroup>
              <p className="px-4 pt-3 text-[12px] text-zinc-500">
                A new step joins to the last one by itself. To join two steps yourself, tap the dot on the right of one, then
                the dot on the left of the other.
              </p>
            </div>
          </MobileBottomSheet>
        </div>

        {selectedNode && (
          <div
            key={selectedNode.id}
            style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
            className="fixed inset-x-1.5 bottom-1.5 z-40 max-h-[75dvh] rounded-xl border shadow-2xl apple-sheet-up md:static md:inset-auto md:z-auto md:max-h-none md:shadow-none md:w-80 shrink-0 bg-[#141416] border-[#262629] p-4 overflow-y-auto no-scrollbar space-y-4"
          >
            <OverlayScrollbar />
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white uppercase tracking-wider">
                {stepName(selectedNode.type, selectedNode.data)}
              </h3>
              <div className="flex items-center gap-1.5">
                {selectedNode.type !== 'trigger' && (
                  <button
                    onClick={deleteSelectedNode}
                    className="flex items-center gap-1 min-h-[32px] text-xs px-2.5 py-1 rounded-lg bg-rose-950/70 hover:bg-rose-900 text-rose-300 border border-rose-800/60"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Close inspector"
                  onClick={() => setSelectedNodeId(null)}
                  className="md:hidden min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg bg-[#1c1c1f] text-zinc-400 hover:text-white border border-[#262629]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {selectedNode.type === 'trigger' && (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Trigger Type</label>
                  <DarkSelect
                    size="md"
                    ariaLabel="Trigger"
                    value={triggerType}
                    onChange={(v) => {
                      setTriggerType(v);
                      updateSelectedNodeData({ triggerType: v });
                    }}
                    options={[
                      { value: 'comment', label: 'Post / Reel Comment' },
                      { value: 'story_reply', label: 'Story Reply' },
                      { value: 'story_mention', label: 'Story Mention' },
                      { value: 'dm_keyword', label: 'DM Keyword' },
                      { value: 'welcome', label: 'First Message (Welcome)' },
                    ]}
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Trigger Keyword(s)</label>
                  <input
                    value={keyword}
                    onChange={(e) => {
                      setKeyword(e.target.value);
                      updateSelectedNodeData({ keyword: e.target.value });
                    }}
                    placeholder="e.g. GUIDE, PDF, *"
                    className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white"
                  />
                </div>
                {triggerType === 'comment' && (
                  <>
                    <div>
                      <label className="block text-xs text-zinc-400 mb-1">
                        Post / Reel Media ID (optional)
                      </label>
                      <input
                        value={mediaId}
                        onChange={(e) => setMediaId(e.target.value)}
                        placeholder="Leave blank for all posts"
                        className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-zinc-400 mb-1">
                        Public Comment Replies (one per line, randomized)
                      </label>
                      <textarea
                        rows={3}
                        value={publicRepliesText}
                        onChange={(e) => setPublicRepliesText(e.target.value)}
                        placeholder={"Check your DMs!\nSent you the link!"}
                        className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white"
                      />
                    </div>
                  </>
                )}
              </div>
            )}

            {selectedNode.type === 'message' && (
              <>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">DM Text</label>
                  <textarea
                    rows={4}
                    value={String(selectedNode.data.text || '')}
                    onChange={(e) => updateSelectedNodeData({ text: e.target.value })}
                    className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white"
                  />
                  <p className="text-[11px] text-zinc-500 mt-1">
                    Variables: {'{{first_name}}'}, {'{{username}}'}
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex justify-between items-center">
                    <label className="text-xs text-zinc-400">Buttons (max 3)</label>
                    {currentButtons.length < 3 && (
                      <button
                        onClick={() =>
                          updateSelectedNodeData({
                            buttons: [
                              ...currentButtons,
                              { id: `btn-${Date.now()}`, title: 'Open Link', url: 'https://' },
                            ],
                          })
                        }
                        className="text-[11px] text-zinc-200 hover:text-white"
                      >
                        + Add Button
                      </button>
                    )}
                  </div>
                  {currentButtons.map((btn, idx) => (
                    <div key={btn.id} className="bg-[#1c1c1f] border border-[#262629] p-2 rounded-lg space-y-1.5">
                      <div className="flex gap-1.5">
                        <input
                          value={btn.title}
                          onChange={(e) => {
                            const next = [...currentButtons];
                            next[idx] = { ...btn, title: e.target.value };
                            updateSelectedNodeData({ buttons: next });
                          }}
                          placeholder="Button Title"
                          className="flex-1 min-w-0 bg-[#0a0a0a] border border-[#262629] rounded px-2 py-1 text-base md:text-xs text-white"
                        />
                        <button
                          onClick={() =>
                            updateSelectedNodeData({
                              buttons: currentButtons.filter((_, i) => i !== idx),
                            })
                          }
                          className="text-rose-400 px-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <input
                        value={btn.url || ''}
                        onChange={(e) => {
                          const next = [...currentButtons];
                          next[idx] = { ...btn, url: e.target.value || undefined };
                          updateSelectedNodeData({ buttons: next });
                        }}
                        placeholder="URL (leave empty for postback)"
                        className="w-full bg-[#0a0a0a] border border-[#262629] rounded px-2 py-1 text-base md:text-xs text-zinc-300"
                      />
                    </div>
                  ))}
                </div>

                <div className="space-y-2">
                  <div className="flex justify-between items-center">
                    <label className="text-xs text-zinc-400">Quick Replies</label>
                    <button
                      onClick={() =>
                        updateSelectedNodeData({
                          quickReplies: [
                            ...currentQuickReplies,
                            { id: `qr-${Date.now()}`, title: 'Yes!' },
                          ],
                        })
                      }
                      className="text-[11px] text-emerald-400 hover:text-emerald-300"
                    >
                      + Add Pill
                    </button>
                  </div>
                  {currentQuickReplies.map((qr, idx) => (
                    <div key={qr.id} className="flex gap-1.5">
                      <input
                        value={qr.title}
                        onChange={(e) => {
                          const next = [...currentQuickReplies];
                          next[idx] = { ...qr, title: e.target.value };
                          updateSelectedNodeData({ quickReplies: next });
                        }}
                        className="flex-1 min-w-0 bg-[#1c1c1f] border border-[#262629] rounded px-2 py-1 text-base md:text-xs text-white"
                      />
                      <button
                        onClick={() =>
                          updateSelectedNodeData({
                            quickReplies: currentQuickReplies.filter((_, i) => i !== idx),
                          })
                        }
                        className="text-rose-400 px-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                <div>
                  <label className="block text-xs text-zinc-400 mb-1">
                    Media Attachment (Cloudinary)
                  </label>
                  <label className="flex items-center justify-center gap-2 border border-dashed border-[#262629] rounded-lg p-3 cursor-pointer hover:border-zinc-500 text-xs text-zinc-300">
                    <Upload className="w-4 h-4" />
                    Upload Image / Audio
                    <input
                      type="file"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void handleCloudinaryUpload(file);
                      }}
                    />
                  </label>
                  {Boolean(selectedNode.data.mediaUrl) && (
                    <p className="text-[11px] text-emerald-400 mt-1 truncate">
                      Attached: {String(selectedNode.data.mediaUrl)}
                    </p>
                  )}
                </div>
              </>
            )}

            {selectedNode.type === 'delay' && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Delay (seconds)</label>
                <input
                  type="number"
                  value={Number(selectedNode.data.seconds || 60)}
                  onChange={(e) => updateSelectedNodeData({ seconds: Number(e.target.value) })}
                  className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white"
                />
              </div>
            )}

            {selectedNode.type === 'condition' && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Tag to check</label>
                <input
                  value={String(selectedNode.data.tag || '')}
                  onChange={(e) => updateSelectedNodeData({ tag: e.target.value })}
                  className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white"
                />
              </div>
            )}

            {selectedNode.type === 'action' && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">{selectedNode.data.action === 'set_stage' ? 'Stage' : 'Tag to add'}</label>
                <input
                  value={String(selectedNode.data.value || '')}
                  onChange={(e) => updateSelectedNodeData({ value: e.target.value })}
                  className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white"
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
