import "@testing-library/jest-dom/vitest";
import { vi } from 'vitest';
import { config as transitionConfig } from 'react-transition-group';

// Keep Bootstrap transitions synchronous in jsdom so timers cannot outlive the document.
transitionConfig.disabled = true;

const originalGetComputedStyle = window.getComputedStyle.bind(window);
const zeroDurationProperties = new Set([
	'transitionDuration',
	'transitionDelay',
	'animationDuration',
	'animationDelay',
]);
const zeroDurationCssProperties = new Set([
	'transition-duration',
	'transition-delay',
	'animation-duration',
	'animation-delay',
]);

vi.stubGlobal('getComputedStyle', (element: Element) => {
	const computedStyle = originalGetComputedStyle(element);
	const getPropertyValue = computedStyle.getPropertyValue.bind(computedStyle);

	return new Proxy(computedStyle, {
		get(target, property) {
			if (property === 'getPropertyValue') {
				return (cssProperty: string) => {
					const value = getPropertyValue(cssProperty);
					return zeroDurationCssProperties.has(cssProperty) && value.trim().length === 0 ? '0s' : value;
				};
			}

			if (typeof property === 'string' && zeroDurationProperties.has(property)) {
				const value = Reflect.get(target, property, target);
				return typeof value === 'string' && value.trim().length > 0 ? value : '0s';
			}

			const value = Reflect.get(target, property, target);
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
});
