import {useState} from 'react';
import {Download, X} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';

export function PWAInstallButton({className = ''}: {className?: string}) {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className={`inline-flex items-center justify-center gap-2 rounded-xl bg-[#1B7A43] px-4 py-2.5 text-sm font-semibold text-white transition active:scale-95 hover:bg-[#156336] min-h-[44px] ${className}`}
      >
        <Download className="h-4 w-4" aria-hidden="true" />
        <span>Install KitchenAI App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={`inline-flex items-center justify-center gap-2 rounded-xl border border-[#EFE6D5] bg-white px-4 py-2.5 text-sm font-semibold text-[#1F2937] transition active:scale-95 hover:bg-[#FFF8EE] min-h-[44px] ${className}`}
        >
          <Download className="h-4 w-4 text-[#1B7A43]" aria-hidden="true" />
          <span>Install on iPhone / iPad</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
            role="dialog"
            aria-modal="true"
            aria-label="Install on iPhone or iPad"
          >
            <div className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-xl border border-[#EFE6D5]">
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-bold text-[#1F2937]">Add to Home Screen</h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close install guide"
                  className="flex h-11 w-11 items-center justify-center rounded-full text-[#5C6573] hover:bg-[#FFF8EE]"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <ol className="mt-4 space-y-3 text-sm text-[#1F2937] leading-relaxed">
                <li>1. Tap the <strong>Share</strong> icon in Safari&apos;s toolbar.</li>
                <li>2. Scroll down and tap <strong>Add to Home Screen</strong>.</li>
                <li>3. Tap <strong>Add</strong> to open KitchenAI full-screen with offline support.</li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-6 w-full rounded-xl bg-[#1B7A43] py-3 text-sm font-semibold text-white min-h-[44px]"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <p className="text-xs text-[#5C6573]">
      Tip: Use your browser menu &ldquo;Add to Home Screen&rdquo; or &ldquo;Install App&rdquo; to save KitchenAI offline.
    </p>
  );
}
