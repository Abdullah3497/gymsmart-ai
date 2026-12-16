import { useEffect, useRef, useState } from 'react';
import { Bot, MessageCircle, Send, X } from 'lucide-react';
import api from '../api/client.js';

export default function PublicChatbot({ gymSlug, gymName }) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState([]);
  const [suggestions, setSuggestions] = useState([
    'What membership plans do you offer?',
    'What are your opening times?',
    'How can I join?',
  ]);
  const endRef = useRef(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, open]);

  async function send(message) {
    const clean = String(message || '').trim();
    if (!clean || busy) return;
    setMessages((current) => [...current, { role: 'user', text: clean }]);
    setInput('');
    setBusy(true);
    try {
      const { data } = await api.post(`/public/gyms/${encodeURIComponent(gymSlug)}/chat`, { message: clean });
      setMessages((current) => [...current, { role: 'assistant', text: data.answer || data.message }]);
      if (Array.isArray(data.suggestions) && data.suggestions.length) setSuggestions(data.suggestions);
    } catch (error) {
      setMessages((current) => [
        ...current,
        {
          role: 'assistant',
          text: error.response?.data?.message || 'The assistant is temporarily unavailable. Please submit an inquiry instead.',
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {open && (
        <div className="fixed bottom-20 right-4 z-50 flex h-[min(520px,calc(100vh-100px))] w-[calc(100vw-32px)] max-w-sm flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl sm:right-6">
          <div className="flex items-center justify-between bg-navy-800 px-4 py-3 text-white">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10">
                <Bot size={18} />
              </div>
              <div>
                <p className="text-sm font-semibold">{gymName ? `${gymName} Assistant` : 'Gym Assistant'}</p>
                <p className="text-[11px] text-slate-300">Public information only</p>
              </div>
            </div>
            <button type="button" onClick={() => setOpen(false)} className="rounded-lg p-1.5 hover:bg-white/10" aria-label="Close chat">
              <X size={18} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto bg-slate-50 px-3 py-4">
            {messages.length === 0 && (
              <div className="mb-4 rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-600">
                Ask about plans, prices, opening times, facilities, location, or joining.
              </div>
            )}
            <div className="space-y-3">
              {messages.map((message, index) => (
                <div key={`${message.role}-${index}`} className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                  <div
                    className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm ${
                      message.role === 'user' ? 'bg-accent text-white' : 'border border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    {message.text}
                  </div>
                </div>
              ))}
              {busy && (
                <div className="flex justify-start">
                  <div className="rounded-2xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-500">Thinking…</div>
                </div>
              )}
              <div ref={endRef} />
            </div>

            {messages.length === 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {suggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => send(suggestion)}
                    className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 hover:border-accent hover:text-accent-dark"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            )}
          </div>

          <form
            className="flex items-center gap-2 border-t border-slate-200 bg-white p-3"
            onSubmit={(event) => {
              event.preventDefault();
              send(input);
            }}
          >
            <input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              maxLength={500}
              placeholder="Ask about the gym…"
              className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-accent"
            />
            <button
              type="submit"
              disabled={busy || !input.trim()}
              className="flex h-9 w-9 items-center justify-center rounded-xl bg-navy-800 text-white disabled:opacity-50"
              aria-label="Send message"
            >
              <Send size={16} />
            </button>
          </form>
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        className="fixed bottom-4 right-4 z-50 flex h-14 items-center gap-2 rounded-full bg-accent px-4 text-sm font-semibold text-white shadow-xl hover:bg-accent-dark sm:right-6"
        aria-label={open ? 'Close gym chatbot' : 'Open gym chatbot'}
      >
        {open ? <X size={20} /> : <MessageCircle size={20} />}
        <span className="hidden sm:inline">{open ? 'Close' : 'Ask Gym AI'}</span>
      </button>
    </>
  );
}
