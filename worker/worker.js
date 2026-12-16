// Worker do site de imóveis — Litoral Home (CNPJ 66.587.343/0001-02 · CRECI 55.162-J)
// Serve os arquivos estáticos (embutidos no deploy) e a API de imóveis.
// Dados no KV (binding IMOVEIS_KV): lista de imóveis, fotos e senha do admin.

const ADMIN_EMAIL = 'emercalcada@gmail.com';

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function getSecret(env) {
  let secret = await env.IMOVEIS_KV.get('auth:secret');
  if (!secret) {
    secret = crypto.randomUUID() + crypto.randomUUID();
    await env.IMOVEIS_KV.put('auth:secret', secret);
  }
  return secret;
}

async function makeToken(env) {
  const secret = await getSecret(env);
  const exp = Date.now() + 1000 * 60 * 60 * 24 * 7;
  const sig = await sha256(secret + ':' + exp);
  return exp + '.' + sig;
}

async function checkToken(env, req) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.replace(/^Bearer\s+/i, '');
  const [exp, sig] = token.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const secret = await getSecret(env);
  return sig === (await sha256(secret + ':' + exp));
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function getImoveis(env) {
  const raw = await env.IMOVEIS_KV.get('imoveis');
  return raw ? JSON.parse(raw) : [];
}

async function saveImoveis(env, list) {
  await env.IMOVEIS_KV.put('imoveis', JSON.stringify(list));
}

function publicImovel(im) {
  return { ...im, fotos: (im.fotos || []).map((_, i) => `/api/foto/${im.id}/${i}?v=${im.fotosVersao || 0}`) };
}

// Reordena/grava as fotos conforme fotosOrdem ([{existente:i}|{nova:j}]); a primeira é a principal.
async function gravarFotos(env, id, body, qtdAntigas) {
  const ordem = Array.isArray(body.fotosOrdem) ? body.fotosOrdem.slice(0, 20) : null;
  if (!ordem) return null;
  const novas = Array.isArray(body.fotosData) ? body.fotosData : [];
  const conteudos = [];
  for (const item of ordem) {
    if (item && typeof item.existente === 'number') {
      const atual = await env.IMOVEIS_KV.get(`foto:${id}:${item.existente}`);
      if (atual) conteudos.push(atual);
    } else if (item && typeof item.nova === 'number' && novas[item.nova]) {
      conteudos.push(String(novas[item.nova]).split(',').pop());
    }
  }
  for (let i = 0; i < qtdAntigas; i++) await env.IMOVEIS_KV.delete(`foto:${id}:${i}`);
  for (let i = 0; i < conteudos.length; i++) await env.IMOVEIS_KV.put(`foto:${id}:${i}`, conteudos[i]);
  return conteudos.map((_, i) => i);
}

function gerarCodigo(list) {
  const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let codigo;
  do {
    codigo = letras[Math.floor(Math.random() * letras.length)]
      + letras[Math.floor(Math.random() * letras.length)]
      + String(Math.floor(1000 + Math.random() * 9000));
  } while (list.some((i) => i.codigo === codigo));
  return codigo;
}


function xmlEsc(v) {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Feed XML no padrão VRSync (Grupo OLX: ZAP, VivaReal e OLX), gerado do mesmo cadastro.
async function feedVRSync(env, url) {
  const list = (await getImoveis(env)).filter((i) => i.ativo !== false && i.portais === true);
  const tipos = { Apartamento: 'Residential / Apartment', Casa: 'Residential / Home', Terreno: 'Residential / Land Lot', Comercial: 'Commercial / Building', Cobertura: 'Residential / Penthouse', 'Kitnet/Studio': 'Residential / Flat' };
  const listings = list.map((im) => {
    const cidade = String(im.cidade || 'Santos/SP').split('/')[0].trim();
    const uf = (String(im.cidade || 'Santos/SP').split('/')[1] || 'SP').trim();
    const fotos = (im.fotos || []).map((_, i) =>
      `        <Item medium="image" caption="Foto ${i + 1}"${i === 0 ? ' primary="true"' : ''}>${xmlEsc(url.origin)}/api/foto/${im.id}/${i}</Item>`).join('\n');
    return `    <Listing>
      <ListingID>${xmlEsc(im.codigo || im.id)}</ListingID>
      <Title>${xmlEsc(String(im.titulo || '').slice(0, 100))}</Title>
      <TransactionType>${im.finalidade === 'aluguel' ? 'For Rent' : 'For Sale'}</TransactionType>
      <PublicationType>STANDARD</PublicationType>
      <DetailViewUrl>${xmlEsc(url.origin)}/imovel/?id=${im.id}</DetailViewUrl>
      <Media>
${fotos}
      </Media>
      <Location displayAddress="${im.endereco ? 'Street' : 'Neighborhood'}">
        <Country abbreviation="BR">Brasil</Country>
        <State abbreviation="${xmlEsc(uf)}">${xmlEsc(uf)}</State>
        <City>${xmlEsc(cidade)}</City>
        <Neighborhood>${xmlEsc(im.bairro || '')}</Neighborhood>
        ${im.endereco ? `<Address>${xmlEsc(im.endereco)}</Address>` : ''}
        <PostalCode>${xmlEsc(String(im.cep || '').replace(/\D/g, ''))}</PostalCode>
      </Location>
      <ContactInfo>
        <Name>Litoral Home - CNPJ 66.587.343/0001-02 · CRECI 55.162-J</Name>
        <Email>${ADMIN_EMAIL}</Email>
        <Telephone>5513982138891</Telephone>
      </ContactInfo>
      <Details>
        <PropertyType>${tipos[im.tipo] || 'Residential / Apartment'}</PropertyType>
        <Description>${xmlEsc(String(im.descricao || im.titulo || '').slice(0, 3000))}</Description>
        ${im.finalidade === 'aluguel'
          ? `<RentalPrice currency="BRL">${Math.round(Number(im.preco || 0))}</RentalPrice>`
          : `<ListPrice currency="BRL">${Math.round(Number(im.preco || 0))}</ListPrice>`}
        ${im.condominio ? `<PropertyAdministrationFee currency="BRL">${Math.round(Number(im.condominio))}</PropertyAdministrationFee>` : ''}
        ${im.iptu ? `<YearlyTax currency="BRL">${Math.round(Number(im.iptu))}</YearlyTax>` : ''}
        ${im.area ? `<LivingArea unit="square metres">${Number(im.area)}</LivingArea>` : ''}
        ${im.dormitorios ? `<Bedrooms>${Number(im.dormitorios)}</Bedrooms>` : ''}
        ${im.suites ? `<Suites>${Number(im.suites)}</Suites>` : ''}
        ${im.banheiros ? `<Bathrooms>${Number(im.banheiros)}</Bathrooms>` : ''}
        ${im.vagas ? `<Garage type="Parking Space">${Number(im.vagas)}</Garage>` : ''}
      </Details>
    </Listing>`;
  }).join('\n');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ListingDataFeed xmlns="http://www.vivareal.com/schemas/1.0/VRSync" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <Header>
    <Provider>Litoral Home Imóveis</Provider>
    <Email>${ADMIN_EMAIL}</Email>
    <ContactName>Litoral Home</ContactName>
    <PublishDate>${new Date().toISOString()}</PublishDate>
    <Telephone>5513982138891</Telephone>
  </Header>
  <Listings>
${listings}
  </Listings>
</ListingDataFeed>`;
  return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'no-store' } });
}

export async function handleApi(env, req, url) {
  const path = url.pathname;
  if (path === '/api/feed/vrsync.xml' && req.method === 'GET') return feedVRSync(env, url);

  if (path === '/api/status' && req.method === 'GET') {
    const hash = await env.IMOVEIS_KV.get('auth:passwordHash');
    return json({ hasPassword: !!hash, adminEmail: ADMIN_EMAIL });
  }

  if (path === '/api/setup' && req.method === 'POST') {
    const existing = await env.IMOVEIS_KV.get('auth:passwordHash');
    if (existing) return json({ error: 'Senha já criada. Faça login.' }, 400);
    const { email, password } = await req.json().catch(() => ({}));
    if ((email || '').toLowerCase() !== ADMIN_EMAIL) return json({ error: 'E-mail não autorizado.' }, 403);
    if (!password || password.length < 6) return json({ error: 'A senha precisa ter pelo menos 6 caracteres.' }, 400);
    await env.IMOVEIS_KV.put('auth:passwordHash', await sha256(password));
    return json({ ok: true, token: await makeToken(env) });
  }

  if (path === '/api/login' && req.method === 'POST') {
    const { email, password } = await req.json().catch(() => ({}));
    const hash = await env.IMOVEIS_KV.get('auth:passwordHash');
    if (!hash) return json({ error: 'Senha ainda não criada. Crie sua senha primeiro.' }, 400);
    if ((email || '').toLowerCase() !== ADMIN_EMAIL || (await sha256(password || '')) !== hash) {
      return json({ error: 'E-mail ou senha incorretos.' }, 401);
    }
    return json({ ok: true, token: await makeToken(env) });
  }

  if (path === '/api/imoveis' && req.method === 'GET') {
    const list = await getImoveis(env);
    const all = url.searchParams.get('all') === '1';
    if (all && !(await checkToken(env, req))) return json({ error: 'Não autorizado.' }, 401);
    const visible = all ? list : list.filter((im) => im.ativo !== false);
    return json({ imoveis: visible.map(publicImovel) });
  }

  const fotoMatch = path.match(/^\/api\/foto\/([\w-]+)\/(\d+)$/);
  if (fotoMatch && req.method === 'GET') {
    const data = await env.IMOVEIS_KV.get(`foto:${fotoMatch[1]}:${fotoMatch[2]}`);
    if (!data) return new Response('Foto não encontrada', { status: 404 });
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    return new Response(bytes, {
      headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=86400' },
    });
  }

  const idMatch = path.match(/^\/api\/imoveis\/([\w-]+)$/);
  if (idMatch && req.method === 'GET') {
    const list = await getImoveis(env);
    const im = list.find((i) => i.id === idMatch[1]);
    if (!im || im.ativo === false) return json({ error: 'Imóvel não encontrado.' }, 404);
    return json({ imovel: publicImovel(im) });
  }

  // Daqui em diante, só logado
  if (!(await checkToken(env, req))) return json({ error: 'Não autorizado. Faça login.' }, 401);

  if (path === '/api/imoveis' && req.method === 'POST') {
    const body = await req.json().catch(() => null);
    if (!body || !body.titulo) return json({ error: 'Informe ao menos o título do imóvel.' }, 400);
    const id = crypto.randomUUID().slice(0, 8);
    let fotos = await gravarFotos(env, id, body, 0);
    if (!fotos) {
      const lista = Array.isArray(body.fotosData) ? body.fotosData.slice(0, 20) : [];
      for (let i = 0; i < lista.length; i++) await env.IMOVEIS_KV.put(`foto:${id}:${i}`, String(lista[i]).split(',').pop());
      fotos = lista.map((_, i) => i);
    }
    const { fotosData, fotosOrdem, ...fields } = body;
    const list = await getImoveis(env);
    const codigoDigitado = String(body.codigo || '').trim().toUpperCase();
    if (codigoDigitado && !/^[A-Z]{2}\d{4}$/.test(codigoDigitado)) return json({ error: 'O código deve ter 2 letras e 4 números, ex.: AB1234.' }, 400);
    if (codigoDigitado && list.some((i) => i.codigo === codigoDigitado)) return json({ error: `O código ${codigoDigitado} já está em uso em outro imóvel.` }, 400);
    const imovel = { ...fields, id, codigo: codigoDigitado || gerarCodigo(list), fotos, ativo: body.ativo !== false, criadoEm: new Date().toISOString() };
    list.unshift(imovel);
    await saveImoveis(env, list);
    return json({ ok: true, imovel: publicImovel(imovel) });
  }

  if (idMatch && req.method === 'PUT') {
    const body = await req.json().catch(() => null);
    if (!body) return json({ error: 'Dados inválidos.' }, 400);
    const list = await getImoveis(env);
    const idx = list.findIndex((i) => i.id === idMatch[1]);
    if (idx < 0) return json({ error: 'Imóvel não encontrado.' }, 404);
    const atual = list[idx];
    let fotos = atual.fotos || [];
    const regravadas = await gravarFotos(env, atual.id, body, fotos.length);
    if (regravadas) fotos = regravadas;
    const { fotosData, fotosOrdem, id, criadoEm, ...fields } = body;
    const codigoDigitado = String(body.codigo || '').trim().toUpperCase();
    if (codigoDigitado && !/^[A-Z]{2}\d{4}$/.test(codigoDigitado)) return json({ error: 'O código deve ter 2 letras e 4 números, ex.: AB1234.' }, 400);
    if (codigoDigitado && list.some((i) => i.id !== atual.id && i.codigo === codigoDigitado)) return json({ error: `O código ${codigoDigitado} já está em uso em outro imóvel.` }, 400);
    list[idx] = { ...atual, ...fields, codigo: codigoDigitado || atual.codigo, fotos, fotosVersao: regravadas ? Date.now() : (atual.fotosVersao || 0) };
    await saveImoveis(env, list);
    return json({ ok: true, imovel: publicImovel(list[idx]) });
  }

  if (idMatch && req.method === 'DELETE') {
    const list = await getImoveis(env);
    const im = list.find((i) => i.id === idMatch[1]);
    if (!im) return json({ error: 'Imóvel não encontrado.' }, 404);
    for (let i = 0; i < (im.fotos || []).length; i++) await env.IMOVEIS_KV.delete(`foto:${im.id}:${i}`);
    await saveImoveis(env, list.filter((i) => i.id !== im.id));
    return json({ ok: true });
  }

  return json({ error: 'Rota não encontrada.' }, 404);
}
