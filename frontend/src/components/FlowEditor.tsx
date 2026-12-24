import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { FlowMotion } from '../flowMotion';
import { takePreloadedFlow, zoomLanded } from '../zoomTransition';
import {
  ReactFlow,
  Background,
  Controls,
  ViewportPortal,
  addEdge,
  useNodesState,
  useEdgesState,
  type Connection,
  type Edge,
  type Node,
  type ReactFlowInstance,
} from '@xyflow/react';
import { ChevronLeft, History, Play, Plus, Upload, Rocket, Save, Trash2, X } from 'lucide-react';
import { FlowHistoryPanel, FlowTestPanel } from './FlowPanels';
import { MobileBottomSheet, SheetGroup, SheetRow } from './MobileBottomSheet';
import OverlayScrollbar from './OverlayScrollbar';
import { PageTour, TourButton, useTour, type TourStep } from './PageTour';
import {
  CHAT_TRIGGERS,
  STEPS,
  STEP_GROUPS,
  StepFields,
  StepIcon,
  TWO_WAYS,
  TriggerFields,
  VariablesHint,
  messageChoices,
  nodeTypes,
  stepName,
  useFlowOptions,
  type FlowButton,
  type QuickReply,
  type StepType,
} from './FlowSteps';
import { imageTooBig } from '../smallPhoto';

const EDITOR_TOUR: TourStep[] = [
  {
    title: 'Build it like a chain of cards',
    body: 'An automation starts from one event, then runs the cards from left to right. Nothing runs for real people until you press Publish, so feel free to try things.',
  },
  {
    target: 'flow-trigger',
    title: '1. What starts it',
    body: 'Open this Trigger card to choose the start: a message with certain words, a first message, a new ticket, or an Instagram comment. For messages and tickets you also pick at least one channel.',
  },
  {
    target: 'flow-message',
    title: '2. What the customer gets',
    body: 'Open a card to change it. In a message you can write text, use the person’s name, and add buttons or quick replies. Each reply can lead to its own path.',
  },
  {
    target: 'flow-add',
    title: '3. Add more steps',
    body: 'Talk: ask a question, answer from Knowledge, wait, or check something. Contact: add a tag or save a detail. Team: assign the chat, create a ticket, add a note, notify the team or hand over to a person.',
  },
  {
    target: 'flow-dot',
    title: '4. Follow the dots',
    body: 'A new step joins the last one by itself. To join two cards yourself, go from the dot on the right of one card to the dot on the left of the next: drag on a computer, tap one then the other on a phone. A card with two dots has two paths, like Yes and No.',
  },
  {
    target: 'flow-name',
    title: '5. Name it',
    body: 'Use a name your team will understand, like “Price questions”. Customers never see it. The name saves by itself.',
  },
  {
    target: 'flow-test',
    title: '6. Test it safely',
    body: 'Write as if you were a customer and watch each step it takes. It is a pretend chat: nothing is sent, saved or changed, so you can test before anything is live.',
  },
  {
    target: 'flow-save',
    title: '7. Save while you work',
    body: 'Save draft keeps your changes without making them live. Save before you leave this page.',
  },
  {
    target: 'flow-publish',
    title: '8. Publish to make it live',
    body: 'From then on it runs by itself. If you change it later, press Publish again. Until then people keep getting the last published version.',
  },
  {
    target: 'flow-history',
    title: '9. See what happened',
    body: 'Once it is live, History lists each person it ran for, which steps they went through, and why it stopped if it did. Look here first when someone says they got no reply.',
  },
];

/** Text a template left for the owner to fill in, like "[your prices]". */
const unfilled = (data: Record<string, unknown>) => JSON.stringify(data).match(/\[your [^\]]*\]/i)?.[0];

const PANELS = [
  { id: 'test', label: 'Test', Icon: Play },
  { id: 'history', label: 'History', Icon: History },
] as const;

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

/** The same card or line with a class name. Kept, so only the ones that change are drawn again. */
const classed = new WeakMap<object, { className: string; copy: object }>();
function withClass<T extends Node | Edge>(item: T, className: string): T {
  const had = classed.get(item);
  if (had?.className === className) return had.copy as T;
  const copy = { ...item, className };
  classed.set(item, { className, copy });
  return copy;
}

/** Automations published before a channel was required run on these three: show them as picked. */
const withChannels = (nodes: Node[], triggerType: string): Node[] =>
  nodes.map((n) =>
    n.type === 'trigger' && CHAT_TRIGGERS.includes(triggerType) && !((n.data.channels as string[]) || []).length
      ? { ...n, data: { ...n.data, channels: ['web', 'whatsapp', 'instagram'] } }
      : n,
  );

interface FlowEditorProps {
  flowId: number;
  onBack: () => void;
  onOpenChat: (subscriberId: string) => void;
}

export function FlowEditor({ flowId, onBack, onOpenChat }: FlowEditorProps) {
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
  const [panel, setPanel] = useState<'test' | 'history' | null>(null);
  const [visited, setVisited] = useState<string[]>([]); // cards lit up by Test or History
  const [lit, setLit] = useState<string[]>([]); // and the lines between them
  const [motion] = useState(() => new FlowMotion());
  const [ready, setReady] = useState(false); // the cards are in place and may show
  // A card or line that was just made, until its animation starts.
  const [arriving, setArriving] = useState<{ node: string | null; from: string | null; edges: string[] } | null>(null);
  const [addOpen, setAddOpen] = useState(false); // phone sheet
  const [menuOpen, setMenuOpen] = useState(false); // computer menu
  const menuRef = useRef<HTMLDivElement | null>(null);
  const options = useFlowOptions();
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !menuRef.current?.contains(e.target as HTMLElement)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [menuOpen]);
  const [publishedSnapshot, setPublishedSnapshot] = useState<string | null>(null);
  const [rfInstance, setRfInstance] = useState<ReactFlowInstance | null>(null);
  const [graphLoaded, setGraphLoaded] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState(''); // to notice changes not saved yet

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
    const early = takePreloadedFlow(flowId);
    const load = () => api(`/api/flows/${flowId}`).then((r) => r.json());
    (early ? early.then((d) => d ?? load()) : load())
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .then(async (d: any) => {
        const loadedName = d.name || '';
        const loadedTrigger = d.trigger_type || 'comment';
        const loadedKw = d.keyword || '';
        const loadedMedia = d.media_id || '';
        const loadedReplies = ((d.public_replies as string[]) || []).join('\n');
        const g = d.draft_graph || {};
        const loadedNodes: Node[] = d.status === 'draft' ? g.nodes || [] : withChannels(g.nodes || [], loadedTrigger);
        const loadedEdges: Edge[] = g.edges || [];

        setName(loadedName);
        savedName.current = loadedName;
        // Drawing many cards takes a moment: not while the editor is still growing out of its row.
        if (loadedNodes.length > 12) await zoomLanded();
        setTriggerType(loadedTrigger);
        setKeyword(loadedKw);
        setMediaId(loadedMedia);
        setPublicRepliesText(loadedReplies);
        setStatus(d.status);
        setNodes(loadedNodes);
        setEdges(loadedEdges);
        setGraphLoaded(true);
        setSavedSnapshot(
          buildSnapshot(loadedName, loadedTrigger, loadedKw, loadedMedia, loadedReplies, loadedNodes, loadedEdges)
        );

        if (d.status === 'published') {
          const pg = d.published_graph || {};
          setPublishedSnapshot(
            buildSnapshot(
              loadedName,
              loadedTrigger,
              loadedKw,
              loadedMedia,
              loadedReplies,
              withChannels(pg.nodes || [], loadedTrigger),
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
    motion.rf = rfInstance;
    // Only once every card has been measured, or it would frame just the first ones.
    let raf = 0;
    const fit = () => {
      if (rfInstance.getNodes().every((n) => n.measured?.width)) {
        void rfInstance.fitView({ padding: 0.2, maxZoom: 1.2 }).then(() => {
          motion.enter(rfInstance.getNodes(), rfInstance.getEdges());
          setReady(true);
        });
      } else raf = requestAnimationFrame(fit);
    };
    raf = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(raf);
  }, [rfInstance, graphLoaded, motion]);

  // Once a new card is drawn and measured, it springs out of the one before it.
  useEffect(() => {
    if (!arriving || !rfInstance) return;
    let raf = 0;
    const start = () => {
      if (arriving.node && !rfInstance.getNode(arriving.node)?.measured?.width) {
        raf = requestAnimationFrame(start);
        return;
      }
      if (arriving.node) motion.arrive(arriving.node, arriving.from, arriving.edges[0] ?? null);
      else arriving.edges.forEach((id) => motion.draw(id, 320, 60));
      setArriving(null);
    };
    raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(start);
    });
    return () => cancelAnimationFrame(raf);
  }, [arriving, rfInstance, motion]);

  /** The dot goes on from `from` through these cards, lighting them up as it gets there. */
  const playTrail = useCallback(
    (from: string | null, stops: string[], onReach?: (index: number) => void) => {
      const add = (id: string) => (old: string[]) => (old.includes(id) ? old : [...old, id]);
      if (!from) {
        setVisited([]);
        setLit([]);
      }
      return motion.travel(from, stops, {
        reach: (i) => {
          setVisited(add(stops[i]));
          onReach?.(i);
        },
        pass: (id) => setVisited(add(id)),
        line: (id) => setLit(add(id)),
      });
    },
    [motion],
  );
  const clearTrail = useCallback(() => {
    motion.stop();
    setVisited([]);
    setLit([]);
  }, [motion]);

  const tour = useTour('flow-editor', graphLoaded);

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
    (params: Connection) => {
      setEdges((eds) => addEdge(params, eds));
      motion.pulse(params.target);
    },
    [setEdges, motion]
  );

  const selectedNode = nodes.find((n) => n.id === selectedNodeId);
  // One side panel at a time: an open card replaces Test or History.
  const justAdded = useRef<string | null>(null); // the view already moves to a new card
  useEffect(() => {
    if (!selectedNodeId) return;
    setPanel(null);
    if (justAdded.current !== selectedNodeId) motion.show(selectedNodeId);
    justAdded.current = null;
  }, [selectedNodeId, motion]);
  const togglePanel = (which: 'test' | 'history') => {
    setSelectedNodeId(null);
    setPanel((p) => (p === which ? null : which));
  };
  // Computers: the panel takes room from the cards, so show them all again in what is left.
  useEffect(() => {
    // A phone has only a strip above the sheet: it shows the Trigger card, once the sheet is up.
    if (!rfInstance || !panel) return;
    const phone = window.innerWidth < 768;
    const timer = window.setTimeout(() => {
      const trigger = rfInstance.getNodes().find((n) => n.type === 'trigger');
      if (!phone) void rfInstance.fitView({ padding: 0.1, duration: 300, maxZoom: 1.2 });
      else if (trigger) motion.show(trigger.id);
    }, phone ? 210 : 80);
    return () => window.clearTimeout(timer);
  }, [panel, rfInstance, motion]);
  const shownNodes = useMemo(
    () =>
      visited.length === 0 && !arriving?.node
        ? nodes
        : nodes.map((n) =>
            n.id === arriving?.node
              ? withClass(n, 'flow-arriving')
              : visited.includes(n.id)
                ? withClass(n, 'flow-visited')
                : n,
          ),
    [nodes, visited, arriving],
  );
  const shownEdges = useMemo(
    () =>
      lit.length === 0 && !arriving
        ? edges
        : edges.map((e) =>
            arriving?.edges.includes(e.id)
              ? withClass(e, 'flow-arriving')
              : lit.includes(e.id)
                ? withClass(e, 'flow-lit')
                : e,
          ),
    [edges, lit, arriving],
  );

  const updateSelectedNodeData = (patch: Record<string, unknown>) => {
    if (!selectedNodeId) return;
    setNodes((nds) =>
      nds.map((n) => (n.id === selectedNodeId ? { ...n, data: { ...n.data, ...patch } } : n))
    );
  };

  const removeEdges = async (gone: Edge[]) => {
    const ids = gone.map((e) => e.id);
    await motion.leave([], ids);
    setEdges((eds) => eds.filter((e) => !ids.includes(e.id)));
  };

  /** Take cards out. A single card in the middle of a chain: the ones before and after it are
      joined, and the rest moves up. A card with several paths leaves them loose, because only
      the owner knows which one should go on. */
  const removeSteps = async (ids: string[]) => {
    const gone = nodes.filter((n) => ids.includes(n.id) && n.type !== 'trigger');
    if (gone.length === 0) return;
    const goneIds = gone.map((n) => n.id);
    if (selectedNodeId && goneIds.includes(selectedNodeId)) setSelectedNodeId(null);
    const touching = edges.filter((e) => goneIds.includes(e.source) || goneIds.includes(e.target));

    const joins: Edge[] = [];
    const moves = new Map<string, number>();
    const [one] = gone;
    const into = touching.filter((e) => e.target === one.id && e.source !== one.id);
    const out = touching.filter((e) => e.source === one.id);
    const next = nodes.find((n) => n.id === out[0]?.target);
    if (gone.length === 1 && out.length === 1 && (out[0].sourceHandle || 'next') === 'next' && next && next.id !== one.id) {
      for (const e of into) {
        const taken = edges.some((x) => x.source === e.source && x.target === next.id && (x.sourceHandle || 'next') === (e.sourceHandle || 'next'));
        if (e.source !== next.id && !taken)
          joins.push({ id: `join-${e.source}-${e.sourceHandle || 'next'}-${next.id}`, source: e.source, sourceHandle: e.sourceHandle ?? null, target: next.id, targetHandle: null });
      }
      // The cards after it, for as long as they go on to the right: a chain that starts again
      // further down from the left stays there.
      const at = new Map(nodes.map((n) => [n.id, n.position.x]));
      const after = new Set([next.id]);
      after.forEach((id) =>
        edges.forEach((e) => e.source === id && e.target !== one.id && (at.get(e.target) ?? 0) > (at.get(id) ?? 0) && after.add(e.target)),
      );
      const shift = next.position.x - one.position.x;
      const width = (n: Node) => n.measured?.width ?? 260;
      const height = (n: Node) => n.measured?.height ?? 120;
      const stay = nodes.filter((n) => n.id !== one.id && !after.has(n.id));
      const free = nodes.every(
        (m) =>
          !after.has(m.id) ||
          stay.every(
            (s) =>
              m.position.x - shift >= s.position.x + width(s) + 20 ||
              s.position.x >= m.position.x - shift + width(m) + 20 ||
              m.position.y >= s.position.y + height(s) + 10 ||
              s.position.y >= m.position.y + height(m) + 10,
          ),
      );
      if (joins.length > 0 && shift > 0 && free) after.forEach((id) => moves.set(id, shift));
    }

    await motion.leave(goneIds, touching.map((e) => e.id));
    if (joins.length > 0) setArriving({ node: null, from: null, edges: joins.map((e) => e.id) });
    if (moves.size > 0) motion.glideNext();
    setNodes((nds) =>
      nds
        .filter((n) => !goneIds.includes(n.id))
        .map((n) => (moves.has(n.id) ? { ...n, position: { ...n.position, x: n.position.x - (moves.get(n.id) ?? 0) } } : n)),
    );
    setEdges((eds) => [...eds.filter((e) => !goneIds.includes(e.source) && !goneIds.includes(e.target)), ...joins]);
  };

  /** A removed choice takes the line from its dot with it. */
  const dropChoice = (choiceId: string) =>
    setEdges((eds) => eds.filter((e) => !(e.source === selectedNodeId && e.sourceHandle === choiceId)));

  const addNode = (type: StepType) => {
    const id = `${type}-${Date.now()}`;
    const rightEdge = (n: Node) => n.position.x + (n.measured?.width ?? 260);
    const bottomEdge = (n: Node) => n.position.y + (n.measured?.height ?? 120);
    // The new step follows the open card, or the furthest one when none is open.
    const last =
      selectedNode ??
      nodes.reduce<Node | null>((a, n) => (!a || rightEdge(n) > rightEdge(a) ? n : a), null);
    // Join it to that card's first free way out. If all are taken it stays loose, so a path
    // that already works never changes by accident.
    const choices = last?.type === 'message' ? messageChoices(last.data) : [];
    const waysOut =
      TWO_WAYS[last?.type ?? '']?.map((w) => w.id) ?? (choices.length > 0 ? choices.map((c) => c.id) : ['next']);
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

    const lineId = `line-${id}`;
    setArriving({ node: id, from: last?.id ?? null, edges: last && freeWay ? [lineId] : [] });
    setNodes((nds) => [...nds, { id, type, position, data: { ...STEPS[type].defaults } }]);
    if (last && freeWay) {
      setEdges((eds) =>
        addEdge({ id: lineId, source: last.id, sourceHandle: freeWay, target: id, targetHandle: null }, eds)
      );
    }
    // Keep working from the new step, so the next one follows it.
    if (selectedNode) {
      justAdded.current = id;
      setSelectedNodeId(id);
    }
    // Once it is drawn, move the view to it. Computers show the whole flow and never zoom in;
    // a phone would shrink a long flow to dots, so it shows the new step and the one before.
    window.setTimeout(() => {
      if (!rfInstance) return;
      void rfInstance.fitView(
        window.innerWidth < 768
          ? { padding: 0.15, duration: 420, maxZoom: 1, nodes: last ? [{ id: last.id }, { id }] : [{ id }] }
          : { padding: 0.2, duration: 420, maxZoom: rfInstance.getZoom() },
      );
    }, 60);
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
    const res = await api(`/api/flows/${flowId}`, {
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
    if (res.ok) setSavedSnapshot(currentSnapshot);
    setSaving(false);
  };

  const handlePublish = async () => {
    if (!hasUnpublishedChanges) return;
    const trigger = nodes.find((n) => n.type === 'trigger');
    if (trigger && CHAT_TRIGGERS.includes(triggerType) && !((trigger.data.channels as string[]) || []).length) {
      setSelectedNodeId(trigger.id); // its panel says what is missing
      return;
    }
    const toFill = nodes.find((n) => unfilled(n.data));
    if (toFill) {
      setSelectedNodeId(toFill.id);
      return;
    }
    await handleSave();
    const res = await api(`/api/flows/${flowId}/publish`, { method: 'POST' });
    if (!res.ok) return;
    setStatus('published');
    setPublishedSnapshot(currentSnapshot);
  };

  const [uploadError, setUploadError] = useState<{ node?: string; text: string } | null>(null);
  const handleCloudinaryUpload = async (file: File) => {
    const node = selectedNode?.id;
    const tooBig = imageTooBig(file);
    setUploadError(tooBig ? { node, text: tooBig } : null);
    if (tooBig) return;
    const formData = new FormData();
    formData.append('file', file);
    const res = await api('/api/media/upload', { method: 'POST', body: formData });
    if (res.ok) {
      const data = await res.json();
      updateSelectedNodeData({ mediaUrl: data.url, mediaType: data.media_type });
    } else {
      const data = await res.json().catch(() => null);
      setUploadError({ node, text: typeof data?.detail === 'string' ? data.detail : 'Upload failed. Please try again.' });
    }
  };

  const currentButtons = (selectedNode?.data.buttons as FlowButton[]) || [];
  const currentQuickReplies = (selectedNode?.data.quickReplies as QuickReply[]) || [];

  return (
    <div
      data-vt="chat"
      data-loaded={Boolean(name)}
      className="flex flex-col h-dvh bg-[#0a0a0a] p-1.5 gap-1.5 overflow-hidden"
    >
      <PageTour steps={EDITOR_TOUR} open={tour.open} onClose={tour.close} />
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
            data-tour="flow-name"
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
          <TourButton
            compact
            onClick={() => {
              setSelectedNodeId(null); // on phones the open panel would cover the cards
              setPanel(null);
              tour.start();
            }}
          />
        </div>
        <div className="shrink-0 flex items-center gap-1.5 md:gap-2">
          {PANELS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              data-tour={`flow-${id}`}
              aria-pressed={panel === id}
              onClick={() => togglePanel(id)}
              className={`max-md:hidden inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border border-[#262629] text-white apple-press ${
                panel === id ? 'bg-white/[0.14]' : 'bg-[#1c1c1f] hover:bg-[#262629]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {label}
            </button>
          ))}
          <div ref={menuRef} className="relative max-md:hidden">
            <button
              type="button"
              data-tour="flow-add"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] text-white apple-press"
            >
              <Plus className="w-3.5 h-3.5" /> Add step
            </button>
            {menuOpen && (
              <div
                role="menu"
                className="ios-menu-enter absolute right-0 top-full mt-2 z-50 w-72 max-h-[calc(100dvh-80px)] overflow-y-auto no-scrollbar rounded-2xl bg-[#1c1c1f] border border-[#262629] shadow-2xl p-1.5"
              >
                {STEP_GROUPS.map((g) => (
                  <div key={g.title} className="pb-1">
                    <div className="px-2.5 pt-2 pb-1 text-[11px] text-zinc-500">{g.title}</div>
                    {g.steps.map((type) => (
                      <button
                        key={type}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          addNode(type);
                        }}
                        className="w-full flex items-center gap-3 px-2.5 py-1.5 rounded-xl text-left hover:bg-white/[0.07]"
                      >
                        <StepIcon type={type} />
                        <span className="min-w-0">
                          <span className="block text-sm text-white">{STEPS[type].name}</span>
                          <span className="block text-[11px] text-zinc-500 truncate">{STEPS[type].hint}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
          <button
            data-tour="flow-save"
            onClick={handleSave}
            disabled={saving}
            className="max-md:hidden shrink-0 flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-[#1c1c1f] hover:bg-[#262629] border border-[#262629] text-white apple-press"
          >
            <Save className="w-3.5 h-3.5" /> {saving ? 'Saving...' : 'Save draft'}
          </button>
          <button
            data-tour="flow-publish"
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
        <div
          ref={(el) => {
            motion.root = el;
          }}
          data-unready={ready ? undefined : ''}
          className="data-unready:[&_.react-flow\_\_viewport]:opacity-0 relative flex-1 min-w-0 bg-[#0a0a0a] border border-[#262629] rounded-xl overflow-hidden max-md:[&_.react-flow\_\_handle]:!w-5 max-md:[&_.react-flow\_\_handle]:!h-5"
        >
          <ReactFlow
            nodes={shownNodes}
            edges={shownEdges}
            onInit={setRfInstance}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onBeforeDelete={async (gone) => {
              // Backspace: the same as the Delete and Remove connection buttons.
              if (gone.nodes.length > 0) void removeSteps(gone.nodes.map((n) => n.id));
              else void removeEdges(gone.edges);
              return false;
            }}
            onNodeClick={(e, node) => {
              // Phones: a tapped dot joins steps. Opening the panel would cover the next dot.
              if (window.innerWidth < 768 && (e.target as Element).closest('.react-flow__handle')) return;
              setSelectedNodeId(node.id);
            }}
            onPaneClick={() => setSelectedNodeId(null)}
            nodeTypes={nodeTypes}
            fitView
            fitViewOptions={{ padding: 0.2, maxZoom: 1.2 }}
            minZoom={0.2}
            maxZoom={2}
            colorMode={lightMode ? 'light' : 'dark'}
          >
            <Background color={lightMode ? '#d4d4d8' : '#262629'} gap={20} />
            <Controls />
            <ViewportPortal>
              <div
                ref={(el) => {
                  motion.layer = el;
                }}
              />
            </ViewportPortal>
          </ReactFlow>
          {/* A tapped line can be removed here: phones have no Backspace key to do it. */}
          {edges.some((e) => e.selected) && (
            <button
              type="button"
              onClick={() => void removeEdges(edges.filter((e) => e.selected))}
              className="apple-press absolute top-3 max-md:top-16 left-1/2 -translate-x-1/2 z-10 h-10 px-4 inline-flex items-center gap-1.5 rounded-full text-sm whitespace-nowrap bg-[#1c1c1f] border border-[#262629] text-white shadow-lg"
            >
              <Trash2 className="w-4 h-4 text-rose-400" /> Remove connection
            </button>
          )}
          <div className={`md:hidden absolute right-3 top-3 z-10 flex items-center gap-2 ${panel ? 'hidden' : ''}`}>
            {PANELS.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                data-tour={`flow-${id}`}
                onClick={() => togglePanel(id)}
                className="apple-press h-10 px-3.5 inline-flex items-center gap-1.5 rounded-full text-sm bg-[#1c1c1f] border border-[#262629] text-white shadow-lg"
              >
                <Icon className="w-4 h-4" /> {label}
              </button>
            ))}
          </div>
          {/* Phones: the top bar has no room for these, and the thumb reaches here. */}
          <div className="md:hidden absolute right-3 bottom-9 z-10 flex items-center gap-2">
            <button
              type="button"
              data-tour="flow-save"
              onClick={() => void handleSave()}
              disabled={saving}
              className="apple-press h-11 px-4 inline-flex items-center gap-1.5 rounded-full text-sm bg-[#1c1c1f] border border-[#262629] text-white shadow-lg"
            >
              <Save className="w-4 h-4" /> {saving ? 'Saving…' : 'Save draft'}
            </button>
            <button
              type="button"
              data-tour="flow-add"
              onClick={() => setAddOpen(true)}
              aria-haspopup="dialog"
              className="apple-press h-11 pl-3.5 pr-4 inline-flex items-center gap-1.5 rounded-full text-sm font-semibold bg-white text-[#0a0a0a] shadow-lg"
            >
              <Plus className="w-4 h-4" /> Add step
            </button>
          </div>
          <MobileBottomSheet open={addOpen} onClose={() => setAddOpen(false)}>
            <div className="px-2 pt-1 pb-2 space-y-3">
              {STEP_GROUPS.map((g) => (
                <SheetGroup key={g.title} title={g.title}>
                  {g.steps.map((type) => (
                    <SheetRow
                      key={type}
                      icon={<StepIcon type={type} />}
                      label={STEPS[type].name}
                      onClick={() => {
                        setAddOpen(false);
                        addNode(type);
                      }}
                    />
                  ))}
                </SheetGroup>
              ))}
              <p className="px-4 text-[12px] text-zinc-500">
                A new step joins to the last one by itself. To join two steps yourself, tap the dot on the right of one, then
                the dot on the left of the other.
              </p>
            </div>
          </MobileBottomSheet>
        </div>

        {panel === 'test' && (
          <FlowTestPanel
            nodes={nodes}
            edges={edges}
            triggerType={triggerType}
            keyword={keyword}
            onPlay={playTrail}
            onHurry={() => motion.hurry()}
            onStop={clearTrail}
            onClose={() => setPanel(null)}
          />
        )}
        {panel === 'history' && (
          <FlowHistoryPanel
            flowId={flowId}
            nodes={nodes}
            onPlay={playTrail}
            onStop={clearTrail}
            onOpenChat={onOpenChat}
            unsaved={currentSnapshot !== savedSnapshot}
            onClose={() => setPanel(null)}
          />
        )}

        {selectedNode && (
          <div
            key={selectedNode.id}
            data-flow-panel
            style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
            className="fixed inset-x-1.5 bottom-1.5 z-40 max-h-[75dvh] rounded-xl border shadow-2xl apple-sheet-up flow-panel md:static md:inset-auto md:z-auto md:max-h-none md:shadow-none md:w-80 shrink-0 bg-[#141416] border-[#262629] p-4 overflow-y-auto no-scrollbar space-y-4"
          >
            <OverlayScrollbar />
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white uppercase tracking-wider">
                {stepName(selectedNode.type, selectedNode.data)}
              </h3>
              <div className="flex items-center gap-1.5">
                {selectedNode.type !== 'trigger' && (
                  <button
                    onClick={() => void removeSteps([selectedNode.id])}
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

            {unfilled(selectedNode.data) && (
              <p className="text-xs text-amber-400" role="status">
                Replace {unfilled(selectedNode.data)} with your own text before you publish.
              </p>
            )}

            {selectedNode.type === 'trigger' && (
              <div className="space-y-3">
                <TriggerFields
                  type={triggerType}
                  keyword={keyword}
                  data={selectedNode.data}
                  onType={(v) => {
                    setTriggerType(v);
                    updateSelectedNodeData({ triggerType: v });
                  }}
                  onKeyword={(v) => {
                    setKeyword(v);
                    updateSelectedNodeData({ keyword: v });
                  }}
                  onChange={updateSelectedNodeData}
                />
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
                  <label className="block text-xs text-zinc-400 mb-1">Message</label>
                  <textarea
                    rows={4}
                    value={String(selectedNode.data.text || '')}
                    onChange={(e) => updateSelectedNodeData({ text: e.target.value })}
                    className="w-full bg-[#1c1c1f] border border-[#262629] rounded-lg px-3 py-2 text-base md:text-sm text-white"
                  />
                  <VariablesHint />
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
                          aria-label={`Remove ${btn.title}`}
                          onClick={() => {
                            updateSelectedNodeData({
                              buttons: currentButtons.filter((_, i) => i !== idx),
                            });
                            dropChoice(btn.id);
                          }}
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
                          if (e.target.value) dropChoice(btn.id); // a link has no path of its own
                        }}
                        placeholder="Link (empty: the button gets its own path)"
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
                            { id: `qr-${Date.now()}`, title: ['Yes', 'No'][currentQuickReplies.length] ?? `Option ${currentQuickReplies.length + 1}` },
                          ],
                        })
                      }
                      className="text-[11px] text-emerald-400 hover:text-emerald-300"
                    >
                      + Add quick reply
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
                        aria-label={`Remove ${qr.title}`}
                        onClick={() => {
                          updateSelectedNodeData({
                            quickReplies: currentQuickReplies.filter((_, i) => i !== idx),
                          });
                          dropChoice(qr.id);
                        }}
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
                        e.target.value = '';
                        if (file) void handleCloudinaryUpload(file);
                      }}
                    />
                  </label>
                  {uploadError && uploadError.node === selectedNode.id && (
                    <p role="alert" className="text-xs text-rose-400 mt-1.5">{uploadError.text}</p>
                  )}
                  {Boolean(selectedNode.data.mediaUrl) && (
                    <p className="text-[11px] text-emerald-400 mt-1 truncate">
                      Attached: {String(selectedNode.data.mediaUrl)}
                    </p>
                  )}
                </div>
              </>
            )}

            {selectedNode.type !== 'trigger' && selectedNode.type !== 'message' && (
              <StepFields
                key={selectedNode.id}
                type={selectedNode.type as StepType}
                data={selectedNode.data}
                options={options}
                onChange={updateSelectedNodeData}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
