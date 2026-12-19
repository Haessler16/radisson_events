import { NextResponse, type NextRequest } from "next/server";
import { getSupabaseEnv, supabaseConfigured } from "@/lib/supabase/env";
import { fetchMyAccess } from "@/lib/supabase/access";
import { updateSession } from "@/lib/supabase/middleware";
import { assertTrustedOrigin, isMutation } from "@/lib/security/csrf";
import {
  buildContentSecurityPolicy,
  cspHeaderName,
  generateNonce,
  staticSecurityHeaders,
} from "@/lib/security/headers";

const CACHE_HEADERS = ["cache-control", "expires", "pragma"] as const;

function harden(response: NextResponse, csp: string, headerName: string): NextResponse {
  const production = process.env.NODE_ENV === "production";
  for (const [key, value] of Object.entries(staticSecurityHeaders(production))) {
    response.headers.set(key, value);
  }
  response.headers.set(headerName, csp);
  return response;
}

function withSessionCookies(response: NextResponse, supabaseResponse: NextResponse) {
  supabaseResponse.cookies.getAll().forEach((cookie) => response.cookies.set(cookie));
  for (const header of CACHE_HEADERS) {
    const value = supabaseResponse.headers.get(header);
    if (value) response.headers.set(header, value);
  }
  return response;
}

export async function middleware(request: NextRequest) {
  const production = process.env.NODE_ENV === "production";
  const nonce = generateNonce();
  const reportOnly = process.env.CSP_MODE === "report-only";
  const csp = buildContentSecurityPolicy(nonce, {
    development: !production,
    reportUri:
      process.env.CSP_REPORT_URI ?? (production ? "/api/csp-report" : undefined),
  });
  const headerName = cspHeaderName(reportOnly);

  const { pathname } = request.nextUrl;
  const isApi = pathname.startsWith("/api");
  const isPublicOAuthMetadata = pathname === "/.well-known/oauth-protected-resource";

  // Camada 1 de CSRF: nenhuma mutação de API sem origem confiável.
  // (As rotas revalidam; o middleware barra cedo, antes de qualquer processamento.)
  // `/api/mcp` fica de fora: usa Bearer token (não cookie) e aplica a própria
  // validação de Host/Origin, permitindo clientes MCP que não enviam Origin.
  if (
    isApi &&
    isMutation(request.method) &&
    pathname !== "/api/csp-report" &&
    pathname !== "/api/mcp"
  ) {
    try {
      assertTrustedOrigin(request);
    } catch {
      return harden(
        NextResponse.json(
          { error: "Origem da requisição não autorizada." },
          { status: 403 },
        ),
        csp,
        headerName,
      );
    }
  }

  // Headers repassados aos Server Components: Next.js aplica o nonce aos seus
  // próprios scripts inline quando encontra a CSP no request.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set(headerName, csp);
  requestHeaders.set("content-security-policy", csp);

  // Sem Supabase configurado, mantém o modo demonstração local (fora de produção).
  if (!supabaseConfigured()) {
    return harden(
      NextResponse.next({ request: { headers: requestHeaders } }),
      csp,
      headerName,
    );
  }

  const { supabaseResponse, user, accessToken } = await updateSession(request, requestHeaders);
  const isLogin = pathname === "/login";
  const isPasswordChange = pathname === "/alterar-senha";

  // Rotas de API respondem 401/403 por conta própria (handleRoute), não são
  // redirecionadas. Páginas são decididas com acesso efetivo do banco.
  if (!isApi && !isPublicOAuthMetadata) {
    if (!user) {
      if (!isLogin) {
        const url = request.nextUrl.clone();
        url.pathname = "/login";
        url.search = "";
        url.searchParams.set("next", pathname);
        return harden(
          withSessionCookies(NextResponse.redirect(url), supabaseResponse),
          csp,
          headerName,
        );
      }
      return harden(supabaseResponse, csp, headerName);
    }

    const { supabaseUrl, supabaseKey } = getSupabaseEnv();
    const sub = typeof user === "object" && user && "sub" in user ? String(user.sub ?? "") : "";
    const access = accessToken && sub
      ? await fetchMyAccess(supabaseUrl, supabaseKey, accessToken, sub)
      : null;

    if (!access) {
      // Sessão inativa/banida/desativada: não redireciona login ↔ dashboard
      // (evita loop). Permanece no login; qualquer outra página volta ao login.
      if (isLogin) return harden(supabaseResponse, csp, headerName);
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      url.search = "";
      url.searchParams.set("denied", "1");
      return harden(
        withSessionCookies(NextResponse.redirect(url), supabaseResponse),
        csp,
        headerName,
      );
    }

    if (isLogin) {
      const url = request.nextUrl.clone();
      url.pathname = access.mustChangePassword ? "/alterar-senha" : "/dashboard";
      url.search = "";
      return harden(
        withSessionCookies(NextResponse.redirect(url), supabaseResponse),
        csp,
        headerName,
      );
    }

    if (access.mustChangePassword && !isPasswordChange) {
      const url = request.nextUrl.clone();
      url.pathname = "/alterar-senha";
      url.search = "";
      return harden(
        withSessionCookies(NextResponse.redirect(url), supabaseResponse),
        csp,
        headerName,
      );
    }
  }

  return harden(supabaseResponse, csp, headerName);
}

export const config = {
  matcher: [
    // Exclui assets estáticos e imagens para não renovar sessão sem necessidade.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
