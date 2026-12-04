import React, { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { authApi } from '../../api/auth';

export function GoogleLogo({ className = 'w-4 h-4 shrink-0' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-8.97z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
      />
    </svg>
  );
}

export function GoogleAuthButton({
  label = 'Continue with Google',
  disabled = false,
  loading = false,
  onCredential,
  onBeforeClick,
  onError,
}) {
  const gsiContainerRef = useRef(null);
  const renderedClientIdRef = useRef('');
  const callbackRef = useRef(onCredential);
  const onErrorRef = useRef(onError);
  const [clientId, setClientId] = useState(import.meta.env.VITE_GOOGLE_CLIENT_ID || '');
  const [gsiReady, setGsiReady] = useState(false);

  useEffect(() => {
    callbackRef.current = onCredential;
    onErrorRef.current = onError;
  }, [onCredential, onError]);

  useEffect(() => {
    let active = true;
    if (clientId) return undefined;
    authApi
      .getGoogleConfig()
      .then((res) => {
        if (active && res?.data?.enabled && res?.data?.client_id) {
          setClientId(res.data.client_id);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [clientId]);

  useEffect(() => {
    if (!clientId) return undefined;

    const initGsi = () => {
      if (!window.google?.accounts?.id || !gsiContainerRef.current) return false;
      if (renderedClientIdRef.current === clientId && gsiContainerRef.current.childElementCount > 0) {
        setGsiReady(true);
        return true;
      }
      try {
        window.google.accounts.id.initialize({
          client_id: clientId,
          callback: (response) => {
            if (response?.credential) {
              callbackRef.current?.(response.credential);
            } else {
              onErrorRef.current?.('Google did not return a valid credential.');
            }
          },
        });
        gsiContainerRef.current.innerHTML = '';
        window.google.accounts.id.renderButton(gsiContainerRef.current, {
          theme: 'outline',
          size: 'large',
          width: 400,
        });
        renderedClientIdRef.current = clientId;
        setGsiReady(true);
        return true;
      } catch (err) {
        console.warn('[GoogleAuthButton] Third-party GIS initialization failed:', err?.message || err);
        setGsiReady(false);
        return true;
      }
    };

    if (initGsi()) return undefined;
    const timer = window.setInterval(() => {
      if (initGsi()) {
        window.clearInterval(timer);
      }
    }, 250);
    const stopTimer = window.setTimeout(() => window.clearInterval(timer), 8000);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(stopTimer);
    };
  }, [clientId]);

  const handleWrapperClickCapture = (e) => {
    if (disabled || loading) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (onBeforeClick && onBeforeClick() === false) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (!gsiReady) {
      e.preventDefault();
      e.stopPropagation();
      onErrorRef.current?.(
        clientId
          ? 'Google Sign-In is still loading or blocked by your browser. Please try again.'
          : 'Google Sign-In is not configured on this environment.'
      );
    }
  };

  const isInactive = disabled || loading;

  return (
    <div
      data-testid="google-auth-wrapper"
      className={`relative w-full ${isInactive ? 'cursor-not-allowed' : 'is-interactive'}`}
      onClickCapture={handleWrapperClickCapture}
    >
      <style>{`
        .miljor-google-btn {
          background-color: #ebe2cf;
          border: 1px solid transparent;
          color: #0c2b24;
          transition: transform .18s ease, box-shadow .18s ease;
          transform: none;
        }
        html.dark .miljor-google-btn {
          background-color: #041f18;
          border: 1px solid transparent;
          color: #f7f3e8;
        }
        [data-testid="google-auth-wrapper"].is-interactive:hover .miljor-google-btn,
        .miljor-google-btn:not(:disabled):hover {
          transform: translateY(-2px);
          box-shadow: 0 9px 20px rgba(125, 94, 47, 0.17);
        }
        html.dark [data-testid="google-auth-wrapper"].is-interactive:hover .miljor-google-btn,
        html.dark .miljor-google-btn:not(:disabled):hover {
          transform: translateY(-2px);
          box-shadow: 0 10px 22px rgba(0, 0, 0, 0.26);
        }
        [data-testid="google-auth-wrapper"].is-interactive:active .miljor-google-btn,
        .miljor-google-btn:not(:disabled):active {
          transform: translateY(0) scale(0.98);
        }
        .miljor-google-btn:focus-visible {
          outline: 2px solid var(--brand-accent);
          outline-offset: 2px;
          transform: none;
        }
        @media (prefers-reduced-motion: reduce) {
          .miljor-google-btn {
            transition: none;
          }
        }
        [data-testid="google-gsi-container"]:not(.hidden) {
          opacity: 0.001;
        }
      `}</style>
      <button
        type="button"
        disabled={isInactive}
        aria-label={label}
        onClick={() => {
          if (onBeforeClick && onBeforeClick() === false) return;
          if (window.google?.accounts?.id) {
            window.google.accounts.id.prompt((notification) => {
              if (notification?.isNotDisplayed?.() || notification?.isSkippedMoment?.() || notification?.isDismissedMoment?.()) {
                onErrorRef.current?.('Google sign-in popup was cancelled or blocked by your browser.');
              }
            });
          }
        }}
        className="miljor-google-btn w-full h-12 px-6 rounded-xl font-sans text-base font-semibold shadow-xs flex items-center justify-center gap-2.5 select-none cursor-pointer transition-all duration-150 disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {loading ? (
          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
        ) : (
          <GoogleLogo className="w-4 h-4 shrink-0" />
        )}
        <span>{loading ? 'Connecting with Google…' : label}</span>
      </button>

      <div
        ref={gsiContainerRef}
        data-testid="google-gsi-container"
        aria-hidden="true"
        className={
          gsiReady && !disabled && !loading
            ? 'absolute inset-0 opacity-[0.001] overflow-hidden flex items-center justify-center cursor-pointer'
            : 'hidden'
        }
      />
    </div>
  );
}
