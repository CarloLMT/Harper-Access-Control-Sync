import { useLocation } from "wouter";
import { Shield, ClipboardList, Waves, FileText, ArrowRight, Car } from "lucide-react";

interface ActionCard {
  icon: React.ReactNode;
  title: string;
  description: string;
  cta: string;
  href: string;
  border: string;
  iconBg: string;
  badge?: string;
}

const actions: ActionCard[] = [
  {
    icon: <ClipboardList className="h-7 w-7 text-amber-700" />,
    title: "New Tenant Registration",
    description:
      "First time registering with Harpers Preserve HOA? Submit your personal information, landlord details, and lease agreement. Staff will review and activate your access.",
    cta: "Start Registration",
    href: "/tenant-registration",
    border: "border-amber-200 hover:border-amber-400",
    iconBg: "bg-amber-50",
    badge: "New residents",
  },
  {
    icon: <Car className="h-7 w-7 text-blue-600" />,
    title: "Amenities Registration",
    description:
      "Register your vehicles, license plates, EZ tags, toll tags, and NFC access cards so gate staff can link them to your community profile.",
    cta: "Register Vehicles & Tags",
    href: "/amenities-registration",
    border: "border-blue-200 hover:border-blue-400",
    iconBg: "bg-blue-50",
  },
  {
    icon: <Waves className="h-7 w-7 text-cyan-600" />,
    title: "Pool Registration & Waiver",
    description:
      "Add your household members for pool access and sign the required pool rules waiver. Included inside the same amenities form — select the pool section when prompted.",
    cta: "Register for Pool Access",
    href: "/amenities-registration",
    border: "border-cyan-200 hover:border-cyan-400",
    iconBg: "bg-cyan-50",
  },
  {
    icon: <FileText className="h-7 w-7 text-green-700" />,
    title: "Lease Renewal",
    description:
      "Already a registered tenant and your lease is expiring? Submit your updated lease document for staff review. Your current access continues unchanged during the review period.",
    cta: "Submit Lease Renewal",
    href: "/tenant-renewal",
    border: "border-green-200 hover:border-green-400",
    iconBg: "bg-green-50",
    badge: "Existing tenants",
  },
];

export default function TenantPortal() {
  const [, navigate] = useLocation();

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-slate-100 flex flex-col">
      <header className="bg-white border-b shadow-sm">
        <div className="max-w-2xl mx-auto px-4 py-4 flex items-center gap-3">
          <div className="p-2 bg-amber-100 rounded-lg">
            <Shield className="h-5 w-5 text-amber-700" />
          </div>
          <div>
            <h1 className="font-semibold text-base leading-tight">Harpers Preserve HOA</h1>
            <p className="text-xs text-muted-foreground">Tenant Services</p>
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-start justify-center px-4 py-10">
        <div className="w-full max-w-2xl space-y-6">
          <div>
            <h2 className="text-2xl font-bold tracking-tight">Tenant Services</h2>
            <p className="text-muted-foreground text-sm mt-1">
              Select the option that applies to you. All forms are available without a login.
            </p>
          </div>

          <div className="grid gap-4">
            {actions.map((action) => (
              <button
                key={`${action.href}-${action.title}`}
                type="button"
                onClick={() => navigate(action.href)}
                className={`w-full text-left rounded-xl border-2 bg-white p-5 transition-all shadow-sm hover:shadow-md ${action.border} group focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500`}
              >
                <div className="flex items-start gap-4">
                  <div className={`p-2.5 rounded-lg ${action.iconBg} shrink-0 mt-0.5`}>
                    {action.icon}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-semibold text-base text-foreground">{action.title}</p>
                      {action.badge && (
                        <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-500">
                          {action.badge}
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-muted-foreground mt-1 leading-relaxed">
                      {action.description}
                    </p>
                  </div>
                  <ArrowRight className="h-5 w-5 text-muted-foreground shrink-0 mt-1 transition-transform group-hover:translate-x-1" />
                </div>
                <div className="mt-3 pl-[52px]">
                  <span className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground underline-offset-2 group-hover:underline">
                    {action.cta}
                    <ArrowRight className="h-3.5 w-3.5" />
                  </span>
                </div>
              </button>
            ))}
          </div>

          <p className="text-center text-xs text-muted-foreground pt-2 pb-6">
            Questions? Contact the HOA office for assistance.
          </p>
        </div>
      </main>
    </div>
  );
}
