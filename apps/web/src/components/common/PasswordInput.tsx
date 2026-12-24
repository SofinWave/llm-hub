import { cn } from "cn";
import { Eye, EyeOff } from "lucide-react";
import { type ComponentProps, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";

/** An input for a secret, masked until its eye button is pressed. */
export function PasswordInput({
  className,
  ...props
}: Omit<ComponentProps<typeof Input>, "type">) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative w-full">
      <Input
        {...props}
        type={shown ? "text" : "password"}
        className={cn("pr-9", className)}
      />
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        className="absolute inset-y-0 right-1 my-auto text-muted-foreground"
        aria-label={shown ? t("Hide typed value") : t("Show typed value")}
        aria-controls={props.id}
        onClick={() => setShown((s) => !s)}
      >
        {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
      </Button>
    </div>
  );
}
