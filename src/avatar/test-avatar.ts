/** An absolute address: it has to work from any folder the app is served from. */
export const testAvatar = () => new URL('models/test-avatar.glb', document.baseURI).href;
