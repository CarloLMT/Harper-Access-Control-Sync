import { useState } from "react";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Waves, Search, ChevronDown, ChevronRight, Users } from "lucide-react";
import { useQuery } from "@tanstack/react-query";

interface PoolPerson {
  id: number;
  poolRegistrationId: number;
  name: string;
  relationship: string | null;
  age: string | null;
}

interface PoolRegistration {
  id: number;
  name: string;
  cellPhone: string | null;
  spouseName: string | null;
  spouseCellPhone: string | null;
  streetAddress: string;
  otherPhone: string | null;
  email1: string;
  email2: string | null;
  applicantType: string;
  createdAt: string;
  persons: PoolPerson[];
}

function usePoolRegistrations() {
  return useQuery<PoolRegistration[]>({
    queryKey: ["pool-registrations"],
    queryFn: async () => {
      const res = await fetch("/api/auth/pool-registrations", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load pool registrations");
      return res.json() as Promise<PoolRegistration[]>;
    },
  });
}

function typeBadge(type: string) {
  const map: Record<string, { label: string; className: string }> = {
    resident: { label: "Resident", className: "bg-blue-100 text-blue-700 border-blue-200" },
    tenant: { label: "Tenant", className: "bg-amber-100 text-amber-700 border-amber-200" },
    guest: { label: "Guest", className: "bg-slate-100 text-slate-600 border-slate-200" },
  };
  const { label, className } = map[type] ?? { label: type, className: "" };
  return <Badge variant="outline" className={className}>{label}</Badge>;
}

function RegistrationRow({ reg }: { reg: PoolRegistration }) {
  const [expanded, setExpanded] = useState(false);
  const hasPeople = reg.persons.length > 0;

  return (
    <>
      <TableRow
        className="cursor-pointer hover:bg-muted/50"
        onClick={() => setExpanded((v) => !v)}
      >
        <TableCell className="w-8">
          {hasPeople ? (
            expanded
              ? <ChevronDown className="h-4 w-4 text-muted-foreground" />
              : <ChevronRight className="h-4 w-4 text-muted-foreground" />
          ) : (
            <span className="w-4 block" />
          )}
        </TableCell>
        <TableCell className="font-medium">
          {reg.name}
          {reg.spouseName && (
            <span className="block text-xs text-muted-foreground">+ {reg.spouseName}</span>
          )}
        </TableCell>
        <TableCell className="text-sm">
          <div>{reg.email1}</div>
          {reg.email2 && <div className="text-muted-foreground text-xs">{reg.email2}</div>}
        </TableCell>
        <TableCell className="text-sm text-muted-foreground">{reg.streetAddress}</TableCell>
        <TableCell>
          <div className="flex items-center gap-1.5">
            {reg.cellPhone && <span className="text-xs text-muted-foreground">{reg.cellPhone}</span>}
          </div>
        </TableCell>
        <TableCell>{typeBadge(reg.applicantType)}</TableCell>
        <TableCell className="text-center">
          {hasPeople ? (
            <Badge variant="secondary" className="gap-1">
              <Users className="h-3 w-3" />
              {reg.persons.length}
            </Badge>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          )}
        </TableCell>
        <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
          {new Date(reg.createdAt).toLocaleDateString(undefined, {
            year: "numeric", month: "short", day: "numeric",
          })}
        </TableCell>
      </TableRow>

      {expanded && hasPeople && (
        <TableRow className="bg-muted/20 hover:bg-muted/20">
          <TableCell />
          <TableCell colSpan={7} className="pb-4 pt-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
              Registered Persons for Pool Access
            </p>
            <div className="rounded-md border bg-white overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted/40">
                  <tr>
                    <th className="text-left px-4 py-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">Name</th>
                    <th className="text-left px-4 py-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">Relationship</th>
                    <th className="text-left px-4 py-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">Age</th>
                  </tr>
                </thead>
                <tbody>
                  {reg.persons.map((p) => (
                    <tr key={p.id} className="border-t">
                      <td className="px-4 py-2">{p.name}</td>
                      <td className="px-4 py-2 text-muted-foreground">{p.relationship ?? "—"}</td>
                      <td className="px-4 py-2 text-muted-foreground">{p.age ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

export default function PoolRegistrations() {
  const { data, isLoading } = usePoolRegistrations();
  const [search, setSearch] = useState("");

  const filtered = (data ?? []).filter((r) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      r.name.toLowerCase().includes(q) ||
      r.email1.toLowerCase().includes(q) ||
      r.streetAddress.toLowerCase().includes(q) ||
      (r.spouseName ?? "").toLowerCase().includes(q)
    );
  });

  return (
    <Layout>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="bg-blue-100 rounded-lg p-2">
              <Waves className="h-5 w-5 text-blue-600" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight">Pool Registrations</h1>
              <p className="text-sm text-muted-foreground">
                Harper's Preserve Community Association — pool access submissions
              </p>
            </div>
          </div>
          {!isLoading && data && (
            <Badge variant="secondary" className="text-sm px-3 py-1">
              {data.length} {data.length === 1 ? "submission" : "submissions"}
            </Badge>
          )}
        </div>

        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between gap-4">
              <div>
                <CardTitle className="text-base">All Submissions</CardTitle>
                <CardDescription>
                  Read-only — pool registrations are not synced to UniFi
                </CardDescription>
              </div>
              <div className="relative w-64">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search name, email, address…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-9 h-9"
                />
              </div>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8" />
                  <TableHead>Name</TableHead>
                  <TableHead>Email</TableHead>
                  <TableHead>Address</TableHead>
                  <TableHead>Phone</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead className="text-center">Pool Persons</TableHead>
                  <TableHead>Submitted</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  Array.from({ length: 5 }).map((_, i) => (
                    <TableRow key={i}>
                      {Array.from({ length: 8 }).map((_, j) => (
                        <TableCell key={j}><Skeleton className="h-4 w-full" /></TableCell>
                      ))}
                    </TableRow>
                  ))
                ) : filtered.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="text-center py-12 text-muted-foreground">
                      {search ? "No registrations match your search." : "No pool registrations submitted yet."}
                    </TableCell>
                  </TableRow>
                ) : (
                  filtered.map((reg) => <RegistrationRow key={reg.id} reg={reg} />)
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </Layout>
  );
}
