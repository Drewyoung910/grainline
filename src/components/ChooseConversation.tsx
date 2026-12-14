import { MessageCircle } from "@/components/icons";

// Desktop: the right-hand side of Messages until a conversation is opened. The
// loading screens show it too, so it never flashes a skeleton first.
export default function ChooseConversation() {
  return (
    <div className="hidden h-full flex-col items-center justify-center px-6 text-center lg:flex">
      <span className="float-gently flex size-14 items-center justify-center rounded-full bg-[#EFEAE0] text-[#2C1F1A]">
        <MessageCircle size={24} />
      </span>
      <p className="mt-4 font-display text-2xl text-neutral-900">Choose a conversation</p>
      <p className="mt-1.5 max-w-xs text-sm text-neutral-500">Pick someone on the left to read and reply. New messages show up here as they arrive.</p>
    </div>
  );
}
