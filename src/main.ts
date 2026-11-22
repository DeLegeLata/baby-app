import { mount } from 'svelte';
import App from './App.svelte';
import { keepUpToDate } from './lib/update';

keepUpToDate();

export default mount(App, { target: document.getElementById('app')! });
