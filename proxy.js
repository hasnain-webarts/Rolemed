import { getToken } from "next-auth/jwt";
import { NextResponse } from "next/server";

/**
 * Next.js 16 Request Proxy
 * Enforces client navigation route guards and decommissioned signup redirection.
 */
const STAFF_ROLES = ["admin", "doctor", "receptionist", "pharmacist", "lab-technician"];

export async function proxy(req) {
  const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
  const { pathname } = req.nextUrl;

  const isLoggedIn = !!token;
  const userRole = token?.role;
  const isStaff = isLoggedIn && STAFF_ROLES.includes(userRole);

  const isDashboardRoute = pathname.startsWith("/dashboard");
  const isAuthRoute = pathname === "/login" || pathname === "/signup";

  // Decommission public signup route - redirect to staff login
  if (pathname === "/signup") {
    return NextResponse.redirect(new URL("/login", req.url));
  }

  // Decommission patient dashboard route
  if (pathname.startsWith("/dashboard/patient")) {
    return NextResponse.redirect(
      new URL(isStaff ? `/dashboard/${userRole}` : "/login", req.url)
    );
  }

  if (isDashboardRoute) {
    if (!isStaff) {
      return NextResponse.redirect(new URL("/login", req.url));
    }

    const pathParts = pathname.split("/");
    const targetDashboard = pathParts[2]; // admin, doctor, receptionist, lab-technician, pharmacist

    if (targetDashboard && targetDashboard !== userRole) {
      return NextResponse.redirect(new URL(`/dashboard/${userRole}`, req.url));
    }
  }

  if (isAuthRoute && isStaff) {
    return NextResponse.redirect(new URL(`/dashboard/${userRole}`, req.url));
  }

  return NextResponse.next();
}

// Export default and middleware alias for backward compatibility
export default proxy;
export const middleware = proxy;

export const config = {
  matcher: ["/dashboard/:path*", "/login", "/signup"],
};

