import { Alert, type AlertProps, Box, type BoxProps } from '@mui/material';

/**
 * Where a result notice appears: a `role="status"` element that is in the DOM, empty, before its
 * text. A screen reader announces a change inside a live region it already knows; one inserted
 * together with its text is skipped by some screen reader and browser pairs. Always rendered;
 * the children are conditional, never the region.
 */
export function StatusRegion({ sx, ...rest }: BoxProps) {
  const own: BoxProps['sx'][] = Array.isArray(sx) ? (sx as BoxProps['sx'][]) : [sx];
  return (
    <Box
      role="status"
      // Empty: out of the flow, so it adds no margin and no flex or Stack gap. Not `display:
      // none`, which would take the region out of the accessibility tree.
      sx={[{ '&:empty': { position: 'absolute' } }, ...own] as BoxProps['sx']}
      {...rest}
    />
  );
}

/** A notice inside a `StatusRegion`. Never a live region itself: MUI's default is `role="alert"`. */
export function Notice(props: Omit<AlertProps, 'role'>) {
  return <Alert {...props} role="presentation" />;
}
