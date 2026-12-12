import { useEffect, useState } from "react";
import { shareLink, shareUrl } from "./share.ts";
import "./ShareButton.css";

interface ShareProps {
  href: string;
  title: string;
  text?: string;
  label?: string;
  className?: string;
  copyOnly?: boolean;
  copied?: string;
}

export function ShareButton({ href, title, text, label, className = "btn ghost sm", copyOnly, copied = "Link copied." }: ShareProps) {
  const [notice, setNotice] = useState<{ href: string; manual?: string }>();
  useEffect(() => {
    if (!notice || notice.manual) return;
    const timer = setTimeout(() => setNotice(undefined), 4500);
    return () => clearTimeout(timer);
  }, [notice]);

  const share = async () => {
    setNotice(undefined);
    const url = shareUrl(href, location);
    const result = await shareLink({ url, title, ...(text && { text }) }, navigator, copyOnly);
    if (result === "copied") setNotice({ href });
    if (result === "manual") setNotice({ href, manual: url });
  };
  return (
    <>
      <button type="button" className={`${className} share-trigger`} onClick={() => void share()}>
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          {copyOnly ? <path d="M7 7h10v11H7zM3 13V3h10" /> : <>
            <path d="m6 9 7-4M6 11l7 4" />
            <circle cx="4" cy="10" r="2.5"/><circle cx="15.5" cy="4" r="2.5"/><circle cx="15.5" cy="16" r="2.5"/>
          </>}
        </svg>
        {label ?? (copyOnly ? "Copy link" : "Share")}
      </button>
      {notice?.href === href && (notice.manual ? (
        <label className="share-manual">
          Copy this link
          <input className="wallet-input" value={notice.manual} readOnly onFocus={(event) => event.target.select()} />
        </label>
      ) : <span role="status" className="share-copied">{copied}</span>)}
    </>
  );
}
