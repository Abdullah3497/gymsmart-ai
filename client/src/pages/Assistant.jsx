import { useEffect, useState } from 'react';
import { Loader2, Trash2 } from 'lucide-react';
import api from '../api/client.js';
import { useToast } from '../context/ToastContext.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { Button, Card, PageHeader } from '../components/ui.jsx';

const SUGGESTIONS = [
  { text: 'How many active members do I have?' },
  { text: 'Which memberships expire this week?' },
  { text: 'What is my total revenue this month?', finance: true },
  { text: 'Which members have pending payments?', finance: true },
  { text: 'How many members attended today?' },
  { text: 'Which members require renewal follow-ups?' },
  { text: "Compare this month's revenue with last month.", finance: true },
];

export default function Assistant() {
  const toast = useToast();
  const { can } = useAuth();
  // Revenue/balance questions need the same access the dashboard requires for finance figures.
  const canFinance = can('payments') || can('reports');
  const suggestions = SUGGESTIONS.filter((s) => canFinance || !s.finance).map((s) => s.text);
  const [conversations, setConversations] = useState([]);
  const [current, setCurrent] = useState(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [configured, setConfigured] = useState(true);
  // Chats being deleted: the button is disabled so slow responses are not sent twice.
  const [deleting, setDeleting] = useState(() => new Set());
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    api.get('/ai/tools').then((r) => setConfigured(r.data.geminiConfigured));
    api.get('/ai/conversations').then((r) => setConversations(r.data));
  }, []);

  async function send(text) {
    const message = text || input;
    if (!message.trim()) return;
    setBusy(true);
    try {
      const { data } = await api.post('/ai/chat', {
        message,
        conversationId: current?._id,
      });
      setCurrent(data.conversation);
      setInput('');
      const list = await api.get('/ai/conversations');
      setConversations(list.data);
    } catch (e) {
      toast.error(e.response?.data?.message || 'Assistant unavailable');
    } finally {
      setBusy(false);
    }
  }

  async function deleteConversation(conversation) {
    if (deleting.has(conversation._id)) return;
    if (!window.confirm(`Delete the chat "${conversation.title}"? This cannot be undone.`)) return;
    setDeleting((set) => new Set(set).add(conversation._id));
    try {
      await api.delete(`/ai/conversations/${conversation._id}`);
      setConversations((list) => list.filter((c) => c._id !== conversation._id));
      if (current?._id === conversation._id) setCurrent(null);
      toast.success('Chat deleted');
    } catch (e) {
      toast.error(e.response?.data?.message || 'Could not delete chat');
    } finally {
      setDeleting((set) => {
        const next = new Set(set);
        next.delete(conversation._id);
        return next;
      });
    }
  }

  async function clearConversations() {
    if (clearing) return;
    if (!window.confirm('Delete all of your previous assistant chats? This cannot be undone.')) return;
    setClearing(true);
    try {
      const { data } = await api.delete('/ai/conversations');
      setConversations([]);
      setCurrent(null);
      toast.success(`${data.deleted} chat${data.deleted === 1 ? '' : 's'} deleted`);
    } catch (e) {
      toast.error(e.response?.data?.message || 'Could not delete chats');
    } finally {
      setClearing(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="AI Gym Assistant"
        subtitle="Answers come from authorized database lookups — never from invented numbers"
      />
      {!configured && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm">
          Add GEMINI_API_KEY to the server .env file to enable the assistant. Membership data remains available elsewhere.
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-[240px_1fr]">
        <Card className="p-3">
          <Button variant="secondary" className="mb-3 w-full" onClick={() => setCurrent(null)}>
            New chat
          </Button>
          <ul className="space-y-1 text-sm">
            {conversations.map((c) => (
              <li
                key={c._id}
                className={`group flex items-center gap-1 rounded-lg ${
                  current?._id === c._id ? 'bg-slate-100 dark:bg-slate-800' : ''
                }`}
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate rounded-lg px-2 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800"
                  onClick={async () => {
                    const { data } = await api.get(`/ai/conversations/${c._id}`);
                    setCurrent(data);
                  }}
                >
                  {c.title}
                </button>
                <button
                  type="button"
                  aria-label={`Delete chat ${c.title}`}
                  title="Delete chat"
                  className="shrink-0 rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:cursor-wait disabled:opacity-60 dark:hover:bg-red-950"
                  disabled={deleting.has(c._id)}
                  onClick={() => deleteConversation(c)}
                >
                  {deleting.has(c._id) ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                </button>
              </li>
            ))}
          </ul>
          {conversations.length > 0 && (
            <button
              type="button"
              className="mt-3 w-full rounded-lg px-2 py-2 text-xs text-slate-500 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950"
              disabled={clearing}
              onClick={clearConversations}
            >
              {clearing ? 'Deleting…' : 'Clear all chats'}
            </button>
          )}
        </Card>
        <Card className="flex min-h-[480px] flex-col">
          <div className="flex-1 space-y-3 overflow-y-auto p-4">
            {(current?.messages || []).map((m, i) => (
              <div
                key={i}
                className={`max-w-[80%] rounded-2xl px-4 py-2 text-sm ${
                  m.role === 'user'
                    ? 'ml-auto bg-navy-800 text-white'
                    : 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-100'
                }`}
              >
                {m.content}
              </div>
            ))}
            {busy && <p className="text-sm text-slate-500">Looking up verified gym data…</p>}
          </div>
          <div className="flex flex-wrap gap-2 border-t border-slate-100 p-3 dark:border-slate-800">
            {suggestions.map((s) => (
              <button
                key={s}
                type="button"
                className="rounded-full border border-slate-200 px-3 py-1 text-xs dark:border-slate-700"
                onClick={() => send(s)}
              >
                {s}
              </button>
            ))}
          </div>
          <form
            className="flex gap-2 border-t border-slate-100 p-3 dark:border-slate-800"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <input
              maxLength={1000}
              aria-label="Ask the assistant"
              className="flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about your gym…"
            />
            <Button disabled={busy}>Send</Button>
          </form>
        </Card>
      </div>
    </div>
  );
}
