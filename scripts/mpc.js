/*
 * Animated introduction to Model Predictive Control.
 *
 * The robot is driven by an actual (tiny) MPC: at every step it samples
 * steering sequences over a finite horizon, discards the ones that collide,
 * keeps the cheapest one, applies only its beginning, and starts over.
 *
 * Each animated slide is a <section data-mpc="...">. The number of visible
 * fragments in the section is the "stage" of the animation, so it follows the
 * clicker in both directions.
 */
(function () {

    const colors = {
        future: '#12304f',
        best: '#0a7d3c',
        bad: '#d00000',
        trail: '#ffffff',
        cable: '#8fbf2f',
    };

    const RESOLUTION = 2; // canvas pixels per slide pixel, to stay sharp on large screens

    const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
    const ease = (v) => { const c = clamp(v); return c * c * (3 - 2 * c); };
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

    const load_image = (src) => {
        const image = new Image();
        image.src = src;
        return image;
    };

    const sprites = {
        rov: load_image('./media/mpc_rov.png'),
        fish: load_image('./media/mpc_clownfish.png'),
        octopus: load_image('./media/mpc_octopus.png'),
    };

    /*********************************************
     * World
     *********************************************/

    // Low-poly rock, in units of its width and height, origin at the middle of its base
    const rock_vertices = [
        [-.50, 0], [-.42, -.30], [-.27, -.52], [-.14, -.88], [.04, -1], [.17, -.90], [.25, -.58], [.40, -.34], [.50, 0],
        [-.05, -.60], [.10, -.33], [-.22, -.22], [.27, -.14], [-.10, 0], [.20, 0],
    ];
    const rock_outline_size = 9;
    const rock_facets = [
        [0, 1, 11, '#aeb6bc'], [1, 2, 11, '#c3cacf'], [2, 9, 11, '#9aa3aa'], [2, 3, 9, '#b7bfc5'], [3, 4, 9, '#d3d9dd'],
        [4, 5, 9, '#a5adb3'], [5, 6, 9, '#7d868d'], [6, 10, 9, '#6f787f'], [9, 10, 11, '#8b949b'], [6, 7, 10, '#899299'],
        [7, 12, 10, '#676f76'], [7, 8, 12, '#757e85'], [0, 11, 13, '#838c93'], [11, 10, 13, '#737c83'],
        [10, 12, 14, '#5a6269'], [10, 14, 13, '#626a71'], [12, 8, 14, '#4f575d'],
    ];

    const segment_distance = (p, a, b) => {
        const dx = b.x - a.x, dy = b.y - a.y;
        const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy));
        return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
    };

    const side = (p, a, b) => Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));

    const segments_distance = (a, b, c, d) => {
        if (side(a, c, d) !== side(b, c, d) && side(c, a, b) !== side(d, a, b)) return 0;
        return Math.min(segment_distance(a, c, d), segment_distance(b, c, d),
            segment_distance(c, a, b), segment_distance(d, a, b));
    };

    const make_world = (config) => {
        const world = { ...config };
        world.rock_points = rock_vertices.map(([x, y]) => ({
            x: config.rock.x + x * config.rock.width,
            y: config.floor + y * config.rock.height,
        }));
        const outline = world.rock_points.slice(0, rock_outline_size);

        // Signed distance to the rock, negative inside
        world.rock_distance = (p) => {
            let d = Infinity, inside = false;
            for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
                const a = outline[i], b = outline[j];
                d = Math.min(d, segment_distance(p, a, b));
                if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
            }
            return inside ? -d : d;
        };

        const is_free = (a, b) => outline.every((c, i) =>
            segments_distance(a, b, c, outline[(i + 1) % outline.length]) >= config.radius);

        // Length of the shortest way to the goal, going over the rock if it is in the way
        const center = { x: config.rock.x, y: config.floor - config.rock.height * .5 };
        const corners = outline.slice(1, -1).map(p => {
            const d = dist(p, center), r = config.radius * 1.35;
            return { x: p.x + (p.x - center.x) / d * r, y: p.y + (p.y - center.y) / d * r };
        });
        const nodes = [...corners, config.goal];
        const to_go = nodes.map((_, i) => i === nodes.length - 1 ? 0 : Infinity);
        for (let pass = 0; pass < nodes.length; pass++) {
            nodes.forEach((a, i) => nodes.forEach((b, j) => {
                const length = dist(a, b) + to_go[j];
                if (length < to_go[i] && is_free(a, b)) to_go[i] = length;
            }));
        }
        world.distance_to_go = (p) => {
            let best = Infinity;
            nodes.forEach((node, i) => {
                const length = dist(p, node) + to_go[i];
                if (length < best && is_free(p, node)) best = length;
            });
            return best === Infinity ? dist(p, config.goal) + 2000 : best;
        };

        return world;
    };

    /*********************************************
     * Model Predictive Control
     *********************************************/

    const DS = 14;            // distance between two points of a trajectory
    const POINTS = 42;        // horizon
    const APPLIED = 8;        // points of the plan really executed before planning again
    const TURNS = [-1, -.72, -.46, -.22, 0, .22, .46, .72, 1];

    // The fish is only known once seen; its motion is then extrapolated
    const fish_at = (world, s) => world.fish && { x: world.fish.x - world.fish.speed * s, y: world.fish.y };

    const make_plan = (world, start, travelled) => {
        const fish_now = fish_at(world, travelled);
        const sees_fish = fish_now && dist(fish_now, start) < world.fish.seen_at;
        const max_turn = world.max_turn;
        const candidates = [];

        for (const first of TURNS) {
            for (const second of TURNS) {
                const points = [start];
                let { x, y, heading } = start;
                let hit = false, arrived = false, closeness = 0;

                for (let i = 1; i <= POINTS && !hit && !arrived; i++) {
                    heading += (i <= POINTS / 2 ? first : second) * max_turn * DS;
                    x += Math.cos(heading) * DS;
                    y += Math.sin(heading) * DS;
                    const p = { x, y, heading };
                    points.push(p);

                    let clearance = Math.min(
                        world.rock_distance(p), world.floor - y, y + world.radius * .4, world.width - x) - world.radius;
                    if (sees_fish) {
                        const fish = fish_at(world, travelled + i * DS);
                        clearance = Math.min(clearance, dist(p, fish) - world.fish.radius - world.radius);
                    }
                    hit = clearance < 0;
                    arrived = dist(p, world.goal) < DS * 1.2;
                    closeness += Math.max(0, 1 - clearance / 35);
                }

                const end = points[points.length - 1];
                const cost = hit ? Infinity
                    : points.length * DS + (arrived ? 0 : world.distance_to_go(end))
                    + 25 * first * first + 12 * (second - first) * (second - first) + 6 * closeness;
                candidates.push({ points, hit, cost });
            }
        }

        const best = candidates.reduce((a, b) =>
            b.cost < a.cost || (a.hit && b.hit && b.points.length > a.points.length) ? b : a);
        return { candidates, best };
    };

    const simulate = (world) => {
        const steps = [];
        let state = world.start, travelled = 0;
        while (steps.length < 40) {
            const { candidates, best } = make_plan(world, state, travelled);
            const applied = Math.min(APPLIED, best.points.length - 1);
            steps.push({ candidates, best, applied, travelled, from: state });
            state = best.points[applied];
            travelled += applied * DS;
            if (dist(state, world.goal) < DS * 1.5) break;
        }
        return steps;
    };

    const along = (points, index) => {
        const i = clamp(Math.floor(index), 0, points.length - 1), j = Math.min(i + 1, points.length - 1);
        const t = clamp(index - i), a = points[i], b = points[j];
        return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, heading: a.heading + (b.heading - a.heading) * t };
    };

    /*********************************************
     * Drawing
     *********************************************/

    const draw_background = (ctx, world) => {
        const { left = 0, width, height, floor } = world;
        const water = ctx.createLinearGradient(0, 0, 0, height);
        water.addColorStop(0, '#c4e0f3');
        water.addColorStop(1, '#86b7de');
        ctx.fillStyle = water;
        ctx.fillRect(left, 0, width - left, height);

        ctx.fillStyle = '#e6d3a8';
        ctx.beginPath();
        ctx.moveTo(left, height);
        for (let x = left; x <= width; x += 20) {
            ctx.lineTo(x, floor - 8 + 7 * Math.sin(x / 95) + 4 * Math.sin(x / 41));
        }
        ctx.lineTo(width, height);
        ctx.fill();

        for (const [a, b, c, color] of rock_facets) {
            const [p, q, r] = [a, b, c].map(i => world.rock_points[i]);
            ctx.fillStyle = ctx.strokeStyle = color;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(q.x, q.y);
            ctx.lineTo(r.x, r.y);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
        }
    };

    const draw_sprite = (ctx, image, { x, y }, width, angle = 0, alpha = 1) => {
        if (!image.complete || !image.naturalWidth) return;
        const height = width * image.naturalHeight / image.naturalWidth;
        ctx.save();
        ctx.globalAlpha *= alpha;
        ctx.translate(x, y);
        ctx.rotate(angle);
        ctx.drawImage(image, -width / 2, -height / 2, width, height);
        ctx.restore();
    };

    const draw_robot = (ctx, world, pose, now, alpha = 1) => {
        const bob = { x: pose.x, y: pose.y + 3 * Math.sin(now * 2) };
        draw_sprite(ctx, sprites.rov, bob, world.robot_width, clamp(pose.heading * .45, -.4, .4) - .12, alpha);
    };

    const CABLE = 480;                      // length of a cable between two robots
    const FOLLOWER = { x: -220, y: 300 };   // first follower, hidden on the left until the whole chain is shown

    // Shape of a cable hanging between two points: height at a distance x from its left end, and where it is the lowest
    const hang = (a, b, length = CABLE) => {
        const [l, r] = a.x < b.x ? [a, b] : [b, a];
        const span = Math.max(r.x - l.x, 6), up = l.y - r.y;
        if (Math.hypot(span, up) >= length * .999) return { l, span, y: (x) => l.y - up * x / span, lowest: up > 0 ? 0 : span };
        const ratio = Math.sqrt(length * length - up * up) / span;
        let z = ratio < 3 ? Math.sqrt(6 * (ratio - 1)) : Math.log(2 * ratio) + Math.log(Math.log(2 * ratio));
        for (let i = 0; i < 6; i++) z -= (Math.sinh(z) - ratio * z) / (Math.cosh(z) - ratio);
        const scale = span / (2 * z), x0 = span / 2 - scale * Math.atanh(up / length), c0 = Math.cosh(x0 / scale);
        return { l, span, y: (x) => l.y - scale * (Math.cosh((x - x0) / scale) - c0), lowest: clamp(x0, 0, span) };
    };

    const draw_cable = (ctx, world, shape, color = colors.cable) => {
        const points = [];
        for (let i = 0; i <= 40; i++) {
            const x = shape.span * i / 40;
            points.push({ x: shape.l.x + x, y: Math.min(shape.y(x), world.floor - 8) });
        }
        draw_path(ctx, points, { color, width: 8 });
    };

    // Cable of the robot when it is alone: it leaves the picture towards the follower,
    // then from above as the robot moves forward, so that it stays clear of the rock
    const own_cable = (world, pose) => {
        const forward = pose.x - world.start.x, climb = ease(forward / 280);
        const end = {
            x: Math.max(FOLLOWER.x, pose.x - 440 + 90 * ease((forward - 280) / 300)),
            y: FOLLOWER.y - 400 * climb,
        };
        const slack = CABLE / dist(world.start, FOLLOWER);
        return hang(end, pose, dist(end, pose) * (slack + (1.04 - slack) * climb));
    };

    const draw_goal = (ctx, world, now, joy = 0) => {
        const { octopus, goal, robot_width } = world;
        const jump = joy * Math.abs(Math.sin(now * 5)) * 28;
        draw_sprite(ctx, sprites.octopus, { x: octopus.x, y: octopus.y - jump }, octopus.width, joy * .08 * Math.sin(now * 5));
        ctx.save();
        ctx.lineWidth = 5;
        ctx.strokeStyle = joy ? colors.best : '#ffffff';
        ctx.setLineDash(joy ? [] : [16, 12]);
        ctx.lineDashOffset = -now * 14;
        ctx.beginPath();
        ctx.arc(goal.x, goal.y, robot_width * .64, 0, 2 * Math.PI);
        ctx.stroke();
        ctx.restore();
    };

    const trace = (ctx, points, from, to) => {
        const a = along(points, from), b = along(points, to);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        for (let i = Math.floor(from) + 1; i < to; i++) ctx.lineTo(points[i].x, points[i].y);
        ctx.lineTo(b.x, b.y);
    };

    const draw_path = (ctx, points, { from = 0, to = points.length - 1, color, width, alpha = 1, dash = [], halo = 0 }) => {
        if (alpha <= 0 || to <= from) return;
        ctx.save();
        ctx.globalAlpha *= alpha;
        ctx.lineJoin = ctx.lineCap = 'round';
        ctx.setLineDash(dash);
        trace(ctx, points, from, to);
        if (halo) {
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = width + halo;
            ctx.stroke();
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.stroke();
        ctx.restore();
    };

    const draw_cross = (ctx, { x, y }, size, alpha = 1) => {
        ctx.save();
        ctx.globalAlpha *= alpha;
        ctx.lineCap = 'round';
        ctx.strokeStyle = colors.bad;
        ctx.lineWidth = size * .45;
        ctx.beginPath();
        ctx.moveTo(x - size, y - size); ctx.lineTo(x + size, y + size);
        ctx.moveTo(x + size, y - size); ctx.lineTo(x - size, y + size);
        ctx.stroke();
        ctx.restore();
    };

    const draw_trail = (ctx, points) => {
        ctx.save();
        ctx.fillStyle = colors.trail;
        points.forEach((p, i) => {
            if (i % 2) return;
            ctx.beginPath();
            ctx.arc(p.x, p.y, 4, 0, 2 * Math.PI);
            ctx.fill();
        });
        ctx.restore();
    };

    // simulated: 0 to 1, the futures unfold. choose: 0 to 1, collisions are crossed out and the best one stands out
    const draw_futures = (ctx, step, { simulated, choose, alpha = 1 }) => {
        const reject = ease(choose * 2), select = ease(choose * 2 - 1);
        const length = ease(simulated) * POINTS;
        for (const { points, hit } of step.candidates) {
            const to = Math.min(length, points.length - 1);
            draw_path(ctx, points, { to, color: colors.future, width: 3, alpha: alpha * .42 * (hit ? 1 - reject : 1 - .65 * select) });
            if (hit) draw_path(ctx, points, { to, color: colors.bad, width: 3, alpha: alpha * reject * (.6 - .3 * select) });
        }
        if (reject > 0) {
            for (const { points, hit } of step.candidates) {
                if (hit) draw_cross(ctx, points[points.length - 1], 9, alpha * reject * (1 - .45 * select));
            }
        }
        if (select > 0) {
            draw_path(ctx, step.best.points, { color: colors.best, width: 11, halo: 8, alpha: alpha * select });
        }
    };

    // What is left of the plan once its beginning has been executed
    const draw_remaining_plan = (ctx, points, from, alpha = 1) =>
        draw_path(ctx, points, { from, color: colors.best, width: 9, alpha, dash: [4, 22] });

    /*********************************************
     * Slide: React / Anticipate
     *********************************************/

    const make_why_scene = (section) => {
        const world = make_world({
            width: 900, height: 600, floor: 540, radius: 44, robot_width: 120, max_turn: .0052,
            start: { x: 100, y: 400, heading: 0 }, goal: { x: 660, y: 400 },
            octopus: { x: 800, y: 455, width: 170 }, rock: { x: 395, width: 270, height: 310 },
        });
        const contexts = [...section.querySelectorAll('canvas')].map(canvas => make_context(canvas, world));
        const steps = simulate(world);
        const path = [world.start, ...steps.flatMap(s => s.best.points.slice(1, s.applied + 1))];

        // Straight to the goal, until the rock
        const contact = (() => {
            const p = { ...world.start };
            while (world.rock_distance(p) > world.radius && p.x < world.goal.x) p.x += 1;
            return p.x - world.start.x;
        })();
        const speed = 170, bump_period = 1.1, bumps = 3;

        const draw_react = (ctx, t, now, playing) => {
            const impact = contact / speed, duration = impact + bumps * bump_period;
            const local = playing ? t % (duration + 1.2) : 0;
            const since = local - impact;
            let travelled = Math.min(local * speed, contact);
            if (since > 0 && since < bumps * bump_period) {
                travelled -= 50 * Math.sin(Math.PI * (since % bump_period) / bump_period);
            }
            const pose = { x: world.start.x + travelled, y: world.start.y, heading: 0 };
            draw_background(ctx, world);
            draw_goal(ctx, world, now);
            if (playing) {
                draw_path(ctx, [pose, { ...pose, x: pose.x + world.robot_width * .5 + 55 }],
                    { color: colors.bad, width: 9, dash: [4, 22], alpha: since > 0 ? 0 : 1 });
            }
            draw_robot(ctx, world, pose, now);
            if (since > 0) {
                const flash = since < bumps * bump_period ? 1 - (since % bump_period) / bump_period : 0;
                draw_cross(ctx, { x: world.start.x + contact + world.radius + 12, y: world.start.y - 8 }, 24 + 14 * flash);
            }
        };

        const draw_anticipate = (ctx, t, now, playing) => {
            const travel = (path.length - 1) * DS / speed;
            const local = playing ? t % (travel + 2.4) : 0;
            const index = Math.min(local * speed / DS, path.length - 1);
            const k = Math.min(Math.floor(index / APPLIED), steps.length - 1);
            const done = playing && local > travel;
            draw_background(ctx, world);
            draw_goal(ctx, world, now, done ? 1 : 0);
            if (playing) {
                draw_trail(ctx, path.slice(0, Math.floor(index)));
                if (!done) draw_remaining_plan(ctx, steps[k].best.points, index - k * APPLIED);
            }
            draw_robot(ctx, world, along(path, index), now);
        };

        // React restarts when Anticipate appears, so that both leave together
        return {
            section,
            draw: (stage, t, now) => {
                draw_react(contexts[0], t, now, stage >= 1);
                draw_anticipate(contexts[1], t, now, stage >= 2);
            },
        };
    };

    /*********************************************
     * Slide: Simulate, Choose, Act, Repeat
     *********************************************/

    const make_loop_scene = (section) => {
        const world = make_world({
            width: 1840, height: 620, floor: 560, radius: 56, robot_width: 150, max_turn: .0042,
            start: { x: 150, y: 400, heading: 0 }, goal: { x: 1460, y: 400 },
            octopus: { x: 1680, y: 460, width: 240 }, rock: { x: 760, width: 390, height: 350 },
            fish: { x: 2140, y: 270, speed: .9, radius: 62, seen_at: 560 },
        });
        const ctx = make_context(section.querySelector('canvas'), world);
        const labels = [...section.querySelectorAll('.mpc-step')];
        const steps = simulate(world);
        const trail_until = (k) => steps.slice(0, k).flatMap(s => s.best.points.slice(0, s.applied));

        const set_active = (index) => labels.forEach((label, i) => label.classList.toggle('active', i === index));

        // Thinking starts slow enough to be followed, then speeds up
        const thinking = (k) => Math.max(.22, 1.9 * Math.pow(.58, k));
        const ACTING = .62, CELEBRATION = 3.2;
        const run_length = (first) => steps.slice(first).reduce((sum, _, i) => sum + thinking(i + first) + ACTING, 0);
        const first_run = run_length(1) + CELEBRATION, next_run = run_length(0) + CELEBRATION;

        const draw_fish = (travelled, now) => {
            const fish = fish_at(world, travelled);
            draw_sprite(ctx, sprites.fish, { x: fish.x, y: fish.y + 4 * Math.sin(now * 3) }, 170, .05 * Math.sin(now * 6));
        };

        const draw_step = (k, { simulated = 0, choose = 0, act = 0, joy = 0 }, now) => {
            const step = steps[k], index = act * step.applied;
            draw_background(ctx, world);
            draw_goal(ctx, world, now, joy);
            const pose = along(step.best.points, index);
            draw_cable(ctx, world, own_cable(world, pose));
            draw_trail(ctx, [...trail_until(k), ...step.best.points.slice(0, Math.floor(index))]);
            draw_fish(step.travelled + index * DS, now);
            if (simulated > 0 && act < 1) draw_futures(ctx, step, { simulated, choose, alpha: 1 - ease(act * 3) });
            if (act > 0 && !joy) draw_remaining_plan(ctx, step.best.points, index, ease(act * 3));
            draw_robot(ctx, world, pose, now);
        };

        const draw_run = (t, now) => {
            const first = t < first_run ? 1 : 0;
            let local = first ? t : (t - first_run) % next_run;
            for (let k = first; k < steps.length; k++) {
                const think = thinking(k);
                if (local < think) {
                    const progress = local / think;
                    if (think > .6) set_active(progress < .55 ? 0 : 1); else set_active(3);
                    draw_step(k, { simulated: progress / .5, choose: (progress - .5) / .45 }, now);
                    return;
                }
                local -= think;
                if (local < ACTING) {
                    set_active(think > .6 ? 2 : 3);
                    draw_step(k, { simulated: 1, choose: 1, act: Math.max(local / ACTING, .001) }, now);
                    return;
                }
                local -= ACTING;
            }
            set_active(3);
            draw_step(steps.length - 1, { act: 1, joy: 1 }, now);
        };

        return {
            section,
            draw: (stage, t, now) => {
                if (stage >= 4) { draw_run(t, now); return; }
                set_active(stage - 1);
                if (stage === 0) draw_step(0, {}, now);
                if (stage === 1) draw_step(0, { simulated: t / 2 }, now);
                if (stage === 2) draw_step(0, { simulated: 1, choose: t / 2 }, now);
                if (stage === 3) draw_step(0, { simulated: 1, choose: 1, act: ease(t / 1.4) }, now);
            },
        };
    };

    /*********************************************
     * Slide: from one robot to the whole chain
     *********************************************/

    const make_chain_scene = (section) => {
        // Starts on the same picture as the previous slide, then moves to the side to show what the robot is tied to
        const SIDE = 1280;
        const world = make_world({
            left: -SIDE, width: 1840, height: 620, floor: 560, radius: 56, robot_width: 150,
            goal: { x: 1460, y: 400 }, octopus: { x: 1680, y: 460, width: 240 }, rock: { x: 760, width: 390, height: 350 },
        });
        const ctx = make_context(section.querySelector('canvas'), { width: 1840, height: 620 });
        const labels = [...section.querySelectorAll('.mpc-step')];
        const sand = world.floor - 8;

        // The leader, two followers, and the cable going up to the surface, out of the picture
        const rest = [{ x: 150, y: 400 }, FOLLOWER, { x: -590, y: 190 }, { x: -900, y: -90 }];
        const moved = (offsets) => rest.map((p, i) => ({ x: p.x + offsets[i][0], y: p.y + offsets[i][1] }));
        const mix = (a, b, v) => a.map((p, i) => ({ x: p.x + (b[i].x - p.x) * v, y: p.y + (b[i].y - p.y) * v }));

        // Each rule, shown by breaking it. mark: where the cross goes
        const mistakes = [
            {
                pose: moved([[0, 75], [0, 105], [0, 50], [0, 0]]),
                broken: (front, back, shape) => shape.y(shape.lowest) > sand - 3,
                mark: (front, back, shape) => ({ x: shape.l.x + shape.lowest, y: sand }),
            },
            {
                pose: moved([[-60, 0], [-100, 0], [150, 40], [200, 0]]),
                broken: (front, back) => front.x - back.x < 150,
                mark: (front, back) => ({ x: (front.x + back.x) / 2, y: (front.y + back.y) / 2 }),
            },
            {
                pose: moved([[85, 0], [-20, 0], [0, 0], [0, 0]]),
                broken: (front, back) => dist(front, back) > CABLE * .985,
                mark: (front, back) => ({ x: (front.x + back.x) / 2, y: (front.y + back.y) / 2 }),
            },
        ];

        const draw_chain = (bodies, { aside = 1, mistake = null }, now) => {
            ctx.save();
            ctx.translate(SIDE * aside, 0);
            draw_background(ctx, world);
            draw_goal(ctx, world, now);
            const crosses = [];
            for (let i = 0; i < bodies.length - 1; i++) {
                const link = [bodies[i], bodies[i + 1], hang(bodies[i], bodies[i + 1])];
                const broken = mistake && mistake.broken(...link);
                draw_cable(ctx, world, link[2], broken ? colors.bad : colors.cable);
                if (broken) crosses.push(mistake.mark(...link));
            }
            for (let i = bodies.length - 2; i >= 0; i--) draw_robot(ctx, world, { ...bodies[i], heading: 0 }, now + i);
            crosses.forEach(cross => draw_cross(ctx, cross, 24));
            ctx.restore();
        };

        const draw_mistake = (mistake, t, now) => {
            const MOVE = 1, HOLD = 1.8, REST = .8;
            const local = (t + REST * .6) % (2 * MOVE + HOLD + REST) - REST;
            const amount = ease(local / MOVE) * (1 - ease((local - MOVE - HOLD) / MOVE));
            draw_chain(mix(rest, mistake.pose, amount), { mistake }, now);
        };

        return {
            section,
            draw: (stage, t, now) => {
                labels.forEach((label, i) => label.classList.toggle('active', i === stage - 1));
                if (stage === 0) draw_chain(rest, { aside: ease((t - .7) / 2) }, now);
                else draw_mistake(mistakes[stage - 1], t, now);
            },
        };
    };

    /*********************************************
     * Slides
     *********************************************/

    const make_context = (canvas, { width, height }) => {
        canvas.width = width * RESOLUTION;
        canvas.height = height * RESOLUTION;
        const ctx = canvas.getContext('2d');
        ctx.scale(RESOLUTION, RESOLUTION);
        return ctx;
    };

    const builders = { why: make_why_scene, loop: make_loop_scene, chain: make_chain_scene };
    const scenes = [...document.querySelectorAll('section[data-mpc]')].map(section => builders[section.dataset.mpc](section));

    const stage_of = (scene) => scene.section.querySelectorAll('.fragment.visible').length;
    const seconds = () => performance.now() / 1000;

    let current = null, stage = 0, since = 0, frame = null;

    const tick = () => {
        const now = seconds();
        current.draw(stage, now - since, now);
        frame = requestAnimationFrame(tick);
    };

    const sync = () => {
        const scene = scenes.find(s => s.section === Reveal.getCurrentSlide()) || null;
        const next_stage = scene ? stage_of(scene) : 0;
        if (scene === current && next_stage === stage) return;
        current = scene;
        stage = next_stage;
        since = seconds();
        cancelAnimationFrame(frame);
        if (current) tick();
    };

    ['ready', 'slidechanged', 'fragmentshown', 'fragmenthidden'].forEach(event => Reveal.on(event, sync));

    // First picture, for the overview and the slide transitions
    Promise.allSettled(Object.values(sprites).map(image => image.decode()))
        .then(() => scenes.forEach(scene => { if (scene !== current) scene.draw(stage_of(scene), 0, 0); }));

})();
