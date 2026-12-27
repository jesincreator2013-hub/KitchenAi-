import {Component, type ErrorInfo, type ReactNode} from 'react';
import {AlertTriangle, RefreshCw, ShieldCheck, Wrench} from 'lucide-react';
import {clearOldAiCache} from '../services/localQwenService';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  errorMessage: string;
  repairing: boolean;
  repairedNotice: string | null;
}

export class AppErrorBoundary extends Component<Props, State> {
  state: State = {
    hasError: false,
    errorMessage: '',
    repairing: false,
    repairedNotice: null,
  };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected runtime or memory error.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[KitchenAI ErrorBoundary]', error, info.componentStack);
  }

  private handleRepairAndReload = async () => {
    this.setState({repairing: true});
    try {
      await clearOldAiCache();
      this.setState({
        repairedNotice: 'Old AI cache cleared & Cloud Safe Mode restored. Reloading...',
      });
      window.setTimeout(() => {
        window.location.reload();
      }, 400);
    } catch {
      this.setState({
        repairing: false,
        repairedNotice: 'Safe Mode restored. Tap Reload App below.',
      });
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen bg-[#FFF8EE] text-[#1F2937] flex items-center justify-center p-5">
        <div className="w-full max-w-lg rounded-3xl border border-[#EFE6D5] bg-white p-6 sm:p-8 shadow-sm space-y-5">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#FEF2F2] text-[#DC2626]">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-[#1F2937]">KitchenAI paused to protect memory</h1>
              <p className="mt-1 text-sm text-[#5C6573]">
                You can clear old AI caches and return immediately to Cloud/Offline Safe Mode.
              </p>
            </div>
          </div>

          {this.state.errorMessage && (
            <p className="rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-3.5 py-2.5 text-xs font-mono text-[#78350F] break-words">
              {this.state.errorMessage}
            </p>
          )}

          {this.state.repairedNotice && (
            <p className="flex items-center gap-2 rounded-xl border border-[#D1FAE5] bg-[#ECFDF5] px-3.5 py-2.5 text-xs font-semibold text-[#065F46]">
              <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{this.state.repairedNotice}</span>
            </p>
          )}

          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              disabled={this.state.repairing}
              onClick={() => void this.handleRepairAndReload()}
              className="inline-flex items-center gap-2 rounded-xl bg-[#1B7A43] px-4 py-3 text-sm font-bold text-white min-h-[44px] disabled:opacity-60"
            >
              <Wrench className="h-4 w-4" aria-hidden="true" />
              <span>{this.state.repairing ? 'Clearing Caches...' : 'Clear Old AI Cache'}</span>
            </button>

            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-4 py-3 text-sm font-semibold text-[#1F2937] min-h-[44px]"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Reload App</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
