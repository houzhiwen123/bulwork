import re
from pathlib import Path

WAD = 10**18
USD_UNIT = 10**6
UNDERLYING_UNIT = 10**8
MARGIN = 10**16
REDEEM = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"
MINT = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf"
BLOCKS = (53_480_533, 53_491_334, 54_990_962)
PRICE = {
    53_480_533: 77_368_295_716_660_000_000_000,
    53_491_334: 77_759_215_172_770_000_000_000,
    54_990_962: 74_829_406_457_960_000_000_000,
}
USD_PRICE = {
    53_480_533: 999_628_290_000_000_000,
    53_491_334: 999_628_290_000_000_000,
    54_990_962: 999_767_650_000_000_000,
}
RAW_ANSWER = {
    53_480_533: 7_736_829_571_666,
    53_491_334: 7_775_921_517_277,
    54_990_962: 7_482_940_645_796,
}
LOGS = (
    Path("evidence/round19-probes/round19_extended_bisect.log"),
    Path("evidence/round19-probes/round19_quote_boundaries_30.log"),
)
PATTERN = re.compile(
    r"OBS_R19 quote_boundary block=(\d+) label=(\S+) tokenIn=(\S+) "
    r"amountIn=(\d+) maximumOut=(\d+)"
)


def div_round(numerator, denominator, rounding):
    if rounding == "floor":
        return numerator // denominator
    return (numerator + denominator - 1) // denominator


def mul_div(a, b, denominator, rounding):
    return div_round(a * b, denominator, rounding)


def load_points():
    points = {}
    for path in LOGS:
        for match in PATTERN.finditer(path.read_text()):
            block, label, token_in, amount, output = match.groups()
            key = (int(block), token_in.lower(), int(amount))
            point = (label, int(output))
            if key in points:
                if points[key][1] != point[1]:
                    raise ValueError(f"conflicting point {key}: {points[key]} vs {point}")
            else:
                points[key] = point
    return points


def quote_redeem(block, amount, style, rounds):
    price = PRICE[block]
    usd_value = mul_div(amount, WAD, USD_UNIT, rounds[0])
    if style == "discounted_price":
        denominator = mul_div(price, WAD - MARGIN, WAD, rounds[1])
        return mul_div(usd_value, UNDERLYING_UNIT, denominator, rounds[2])
    if style == "value_margin":
        value = mul_div(usd_value, WAD + MARGIN, WAD, rounds[1])
        return mul_div(value, UNDERLYING_UNIT, price, rounds[2])
    if style == "amount_margin":
        adjusted = mul_div(amount, WAD + MARGIN, WAD, rounds[1])
        return mul_div(adjusted, WAD * UNDERLYING_UNIT, USD_UNIT * price, rounds[2])
    if style == "output_margin":
        fair_output = mul_div(amount, WAD * UNDERLYING_UNIT, USD_UNIT * price, rounds[0])
        return mul_div(fair_output, WAD + MARGIN, WAD, rounds[1])
    if style == "single_discounted":
        denominator = USD_UNIT * mul_div(price, WAD - MARGIN, WAD, rounds[1])
        return mul_div(amount, WAD * UNDERLYING_UNIT, denominator, rounds[2])
    if style == "single_margin":
        return mul_div(amount, WAD * UNDERLYING_UNIT * (WAD + MARGIN), USD_UNIT * price * WAD, rounds[2])
    if style == "raw_feed":
        discounted = mul_div(RAW_ANSWER[block], 99, 100, rounds[1])
        return mul_div(amount, 10**10, discounted, rounds[2])
    if style == "usd_price":
        numerator = amount * WAD * UNDERLYING_UNIT * USD_PRICE[block]
        denominator = USD_UNIT * price * WAD
        return div_round(numerator, denominator, rounds[2])
    if style == "usd_price_inverse":
        numerator = amount * WAD * UNDERLYING_UNIT * WAD
        denominator = USD_UNIT * price * USD_PRICE[block]
        return div_round(numerator, denominator, rounds[2])
    raise ValueError(style)


def quote_mint(block, amount, style, rounds):
    price = PRICE[block]
    oracle_value = mul_div(amount, price, UNDERLYING_UNIT, rounds[0])
    if style == "value_margin":
        max_value = mul_div(oracle_value, WAD + MARGIN, WAD, rounds[1])
        return div_round(max_value, WAD // USD_UNIT, rounds[2])
    if style == "price_margin":
        adjusted_price = mul_div(price, WAD + MARGIN, WAD, rounds[0])
        adjusted_value = mul_div(amount, adjusted_price, UNDERLYING_UNIT, rounds[1])
        return div_round(adjusted_value, WAD // USD_UNIT, rounds[2])
    if style == "amount_margin":
        adjusted_amount = mul_div(amount, WAD + MARGIN, WAD, rounds[0])
        adjusted_value = mul_div(adjusted_amount, price, UNDERLYING_UNIT, rounds[1])
        return div_round(adjusted_value, WAD // USD_UNIT, rounds[2])
    if style == "output_margin":
        fair_output = mul_div(amount, price, 10**20, rounds[0])
        return mul_div(fair_output, WAD + MARGIN, WAD, rounds[1])
    if style == "single_value_margin":
        return mul_div(amount, price * (WAD + MARGIN), UNDERLYING_UNIT * WAD * (WAD // USD_UNIT), rounds[2])
    if style == "raw_feed":
        return div_round(amount * RAW_ANSWER[block] * 101, 10**10 * 100, rounds[2])
    if style == "usd_price":
        return div_round(oracle_value * (WAD + MARGIN) * WAD, WAD * (WAD // USD_UNIT) * USD_PRICE[block], rounds[2])
    if style == "usd_price_inverse":
        return div_round(oracle_value * (WAD + MARGIN) * USD_PRICE[block], WAD * (WAD // USD_UNIT) * WAD, rounds[2])
    raise ValueError(style)


def candidate_results(points):
    results = []
    for direction, quote, styles, rounds_count in (
        ("redeem", quote_redeem, ("discounted_price", "value_margin", "amount_margin", "output_margin", "single_discounted", "single_margin", "raw_feed", "usd_price", "usd_price_inverse"), 3),
        ("mint", quote_mint, ("value_margin", "price_margin", "amount_margin", "output_margin", "single_value_margin", "raw_feed", "usd_price", "usd_price_inverse"), 3),
    ):
        for style in styles:
            for mask in range(2**rounds_count):
                rounds = tuple("ceil" if mask & (1 << i) else "floor" for i in range(rounds_count))
                mismatches = []
                relevant = 0
                for (block, token_in, amount), (label, expected) in points.items():
                    if (token_in == REDEEM) != (direction == "redeem"):
                        continue
                    relevant += 1
                    actual = quote(block, amount, style, rounds)
                    if actual != expected:
                        mismatches.append((label, amount, expected, actual, actual - expected))
                results.append((relevant - len(mismatches), relevant, direction, style, rounds, mismatches))
    return sorted(results, key=lambda item: (-item[0], sum(abs(m[4]) for m in item[5])))


def main():
    points = load_points()
    print(f"unique_boundary_points={len(points)}")
    for direction in ("redeem", "mint"):
        count = sum((token_in == REDEEM) == (direction == "redeem") for _, token_in, _ in points)
        print(f"{direction}_points={count}")
    results = candidate_results(points)
    for direction in ("redeem", "mint"):
        directional = [result for result in results if result[2] == direction]
        top_matches = directional[0][0]
        print(f"{direction}_best={top_matches}/{directional[0][1]}")
        styles = dict.fromkeys(result[3] for result in directional)
        for style in styles:
            best = next(result for result in directional if result[3] == style)
            matches, relevant, _, _, rounds, mismatches = best
            print(
                f"candidate={direction}/{style}/{''.join('c' if r == 'ceil' else 'f' for r in rounds)} "
                f"matches={matches}/{relevant} mismatches={mismatches}"
            )


if __name__ == "__main__":
    main()
