import { fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import AuthBackLink, { RememberPublicPage } from '../components/AuthBackLink.jsx';

function Pages({ initial }) {
  return (
    <MemoryRouter initialEntries={[initial]}>
      <RememberPublicPage />
      <Routes>
        <Route path="/" element={<h1>Home page</h1>} />
        <Route path="/gym/:slug" element={<><h1>Gym page</h1><Link to="/login">Staff login</Link></>} />
        <Route path="/login" element={<><AuthBackLink /><h1>Staff login page</h1><Link to="/register">Register</Link><Link to="/portal/login">Member login</Link></>} />
        <Route path="/register" element={<><AuthBackLink /><h1>Register page</h1><Link to="/login">Sign in</Link></>} />
        <Route path="/portal/login" element={<><AuthBackLink /><h1>Member login page</h1><Link to="/login">Staff sign in</Link></>} />
      </Routes>
    </MemoryRouter>
  );
}

describe('Back button on sign-in pages', () => {
  beforeEach(() => sessionStorage.clear());

  it('goes straight back to the gym page after switching between sign-in pages', () => {
    render(<Pages initial="/gym/iron-valley" />);
    fireEvent.click(screen.getByText('Staff login'));
    fireEvent.click(screen.getByText('Register'));
    fireEvent.click(screen.getByText('Sign in'));
    fireEvent.click(screen.getByText('Member login'));
    fireEvent.click(screen.getByText('Staff sign in'));
    expect(screen.getByRole('heading', { name: 'Staff login page' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { name: 'Gym page' })).toBeTruthy();
  });

  it('goes to the home page when the sign-in page was opened directly', () => {
    render(<Pages initial="/portal/login" />);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { name: 'Home page' })).toBeTruthy();
  });
});
