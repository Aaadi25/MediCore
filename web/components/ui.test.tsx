import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Badge, ErrorState, Field, Table } from './ui';

describe('ui components', () => {
  it('Field shows accessible validation error', () => {
    render(<Field id="e" label="Email" error="Enter a valid email" />);
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid email');
  });
  it('Badge maps status to label', () => { render(<Badge>checked_in</Badge>); expect(screen.getByText('checked in')).toBeInTheDocument(); });
  it('Table renders empty state', () => { render(<Table rows={[]} cols={[]} empty="No appointments" />); expect(screen.getByText('No appointments')).toBeInTheDocument(); });
  it('ErrorState shows restricted message for 403 with request ref', () => {
    render(<ErrorState error={{ status: 403, message: 'You are not allowed', requestId: 'abc123' }} />);
    expect(screen.getByText('Access restricted')).toBeInTheDocument(); expect(screen.getByText(/abc123/)).toBeInTheDocument();
  });
});
