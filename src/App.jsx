import React, { useEffect, useState } from 'react';
import './style.css';
import { createRoot } from 'react-dom/client';

function App() {
    const [status, setStatus] = useState(null);
    const [error, setError] = useState('');

    useEffect(() => {
        const controller = new AbortController();
        fetch('/api/v1/health', { signal: controller.signal, headers: { Accept: 'application/json' } })
            .then(response => {
                if (!response.ok) throw new Error('The backend could not be reached.');
                return response.json();
            })
            .then(payload => setStatus(payload.data))
            .catch(error => { if (error.name !== 'AbortError') setError(error.message); });
        return () => controller.abort();
    }, []);

    return (
        <main className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center px-6 py-16">
            <section className="w-full max-w-3xl">
                <p className="text-xs font-semibold uppercase tracking-[0.3em] text-emerald-400">Development workspace</p>
                <h1 className="mt-5 text-5xl font-semibold tracking-tight">AI Sales Intelligence</h1>
                <p className="mt-5 max-w-xl text-lg text-slate-400">Your foundation for smarter sales. Node.js and Express power the backend, with a React interface built using Vite.</p>
                <div className="mt-10 grid gap-4 sm:grid-cols-3">
                    {[
                        ['Frontend', 'React is running'],
                        ['Backend', error || (status ? `API ${status.status}` : 'Connecting…')],
                        ['Runtime', error ? 'Unavailable' : status ? status.runtime : 'Checking…'],
                    ].map(([label, value]) => (
                        <div key={label} className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
                            <p className="text-sm text-slate-400">{label}</p>
                            <p className="mt-3 font-medium">{value}</p>
                        </div>
                    ))}
                </div>
                <p role="status" className="mt-8 text-sm text-emerald-400">{error ? error : status ? 'All systems connected. Ready to build.' : 'Checking your local services…'}</p>
            </section>
        </main>
    );
}

createRoot(document.getElementById('root')).render(<App />);
