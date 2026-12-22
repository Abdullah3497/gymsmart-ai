import { Component } from 'react';

/**
 * Keeps a rendering error in the member portal from leaving a blank white page: shows what failed
 * and a way back to the sign-in page.
 */
export default class PortalErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('Member portal crashed:', error, info?.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-50 px-4 text-center">
        <h1 className="text-lg font-semibold text-slate-900">The member portal could not be shown</h1>
        <p className="max-w-md text-sm text-slate-600">Please share this message with the gym so it can be fixed:</p>
        <pre className="max-w-xl whitespace-pre-wrap rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-left text-xs text-red-800">
          {String(error?.message || error)}
        </pre>
        <div className="flex gap-2">
          <button type="button" onClick={() => window.location.reload()} className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium">
            Try again
          </button>
          <button
            type="button"
            onClick={() => {
              localStorage.removeItem('gs_portal_token');
              window.location.href = '/portal/login';
            }}
            className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white"
          >
            Back to login
          </button>
        </div>
      </div>
    );
  }
}
