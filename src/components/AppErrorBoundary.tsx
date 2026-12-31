import React from 'react';
import { ErrorBoundary } from './ErrorBoundary';

interface AppErrorBoundaryProps {
  children: React.ReactNode;
}

export function AppErrorBoundary({ children }: AppErrorBoundaryProps) {
  return <ErrorBoundary sectionName="KitchenAI App">{children}</ErrorBoundary>;
}

export default AppErrorBoundary;
