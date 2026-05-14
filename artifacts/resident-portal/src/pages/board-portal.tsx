import { BoardLayout } from "@/components/board-layout";
import { ReportsContent } from "./reports";

export default function BoardPortal() {
  return (
    <BoardLayout>
      <ReportsContent isBoard />
    </BoardLayout>
  );
}
