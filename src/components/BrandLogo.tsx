import type { ImgHTMLAttributes } from 'react';
import { useTheme } from '../context/ThemeContext';

/**
 * The YouChem logo on a transparent background, with a light-coloured
 * variant for dark mode so it never shows up as a white box.
 */
export function BrandLogo(props: Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'>) {
  const { theme } = useTheme();
  return (
    <img
      {...props}
      src={theme === 'dark' ? '/logo-dark.png' : '/logo-light.png'}
      draggable={false}
    />
  );
}
