import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";

const fields = [
  { name: "title", label: "游戏名称", placeholder: "游戏标题" },
  { name: "game_type", label: "游戏类型", placeholder: "例如 动作、策略或模拟" },
  { name: "who", label: "作者", placeholder: "作者名或账号" },
  { name: "post_url", label: "原帖链接", placeholder: "https://" },
  { name: "play_url", label: "试玩链接", placeholder: "https://" },
  { name: "models", label: "使用的模型", placeholder: "例如 Claude Opus 5.6" },
  { name: "tools", label: "使用的工具", placeholder: "例如 Three.js" },
  { name: "highlight", label: "玩法简介", placeholder: "简单说明这款游戏怎么玩", multiline: true },
  { name: "contact", label: "联系方式", placeholder: "方便我们联系你的方式" },
] as const;

export function SubmitIdeaDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content className="modal">
          <div className="flex items-start justify-between gap-4 border-b-4 bg-coral p-4 sm:p-6">
            <div className="space-y-2">
              <Dialog.Title className="text-xl leading-snug font-black sm:text-2xl">申请收录</Dialog.Title>
              <Dialog.Description className="text-sm font-semibold">
                填写游戏信息后即可申请收录。提交功能即将开放。
              </Dialog.Description>
            </div>
            <Dialog.Close className="key key-square" aria-label="关闭">
              <X size={20} />
            </Dialog.Close>
          </div>
          <form
            className="space-y-4 p-4 sm:p-6"
            onSubmit={(event) => event.preventDefault()}
          >
            {fields.map((field) => (
              <label key={field.name} className="block text-sm font-bold">
                {field.label}
                {"multiline" in field ? (
                  <textarea
                    name={field.name}
                    rows={4}
                    maxLength={400}
                    placeholder={field.placeholder}
                    className="mt-1 w-full resize-y border-2 bg-inset px-3 py-2 font-semibold outline-none placeholder:font-medium placeholder:text-muted"
                  />
                ) : (
                  <input
                    name={field.name}
                    maxLength={field.name === "game_type" ? 80 : 200}
                    placeholder={field.placeholder}
                    className="mt-1 h-11 w-full border-2 bg-inset px-3 font-semibold outline-none placeholder:font-medium placeholder:text-muted"
                  />
                )}
              </label>
            ))}
            <button type="submit" className="key key-dark min-h-12 w-full text-base" disabled>
              提交
            </button>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
