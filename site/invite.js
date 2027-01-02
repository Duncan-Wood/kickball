(() => {
  const here = `${location.origin}${location.pathname.replace(/index\.html$/, '')}`;
  const team = new URLSearchParams(location.search).get('team');
  const invite = /^#invite=([a-z0-9]{20})$/.exec(location.hash);
  if (team !== null && invite !== null) {
    const query = new URLSearchParams({
      client_id: window.KICKBALL.googleClientId,
      redirect_uri: here,
      response_type: 'token',
      scope: 'https://www.googleapis.com/auth/drive.file',
      prompt: 'select_account',
      state: `${team}.${invite[1]}`,
    });
    location.replace(`https://accounts.google.com/o/oauth2/v2/auth?${query}`);
    return;
  }
  const returned = new URLSearchParams(location.hash.slice(1));
  const state = /^([a-z0-9]{12})\.([a-z0-9]{20})$/.exec(returned.get('state') ?? '');
  if (state === null) return;
  const [, returnedTeam, code] = state;
  if (!returned.has('access_token')) {
    location.replace(`${here}?team=${returnedTeam}`);
    return;
  }
  try {
    sessionStorage.setItem('kickball-captain-sign-in', JSON.stringify({
      accessToken: returned.get('access_token'),
      expiresAt: Date.now() + Number(returned.get('expires_in')) * 1000,
    }));
    sessionStorage.setItem('kickball-captain-invite', code);
  } catch (storageUnavailable) {
    location.replace(`${here}?team=${returnedTeam}`);
    return;
  }
  location.replace(`${here}?team=${returnedTeam}#captain`);
})();
