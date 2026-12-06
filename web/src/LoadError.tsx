import { Alert, Button } from '@mui/material';
import { Component, type ReactNode } from 'react';

/**
 * Catches a lazy chunk that failed to load (an open tab after a rebuild asks for old chunk
 * names) so the app bar and nav stay, and offers a reload instead of a blank page (ticket 0380).
 */
export class LoadError extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Alert
        severity="error"
        sx={{ m: 1 }}
        role="alert"
        action={
          <Button
            color="inherit"
            size="small"
            onClick={() => {
              window.location.reload();
            }}
          >
            Reload
          </Button>
        }
      >
        This page could not load. Reload the dashboard.
      </Alert>
    );
  }
}
