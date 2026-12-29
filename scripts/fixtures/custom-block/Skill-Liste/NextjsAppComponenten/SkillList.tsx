/*
 *  Copyright (C) 2026 Tarik Khairalla (khairalla-code)
 *   https://khairalla-code.com | https://github.com/tKhaira11a/wp-next-app-complete-.git
 *
 *  This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License along with this program. If not, see <https://www.gnu.org/licenses/>.
 *
 */

export interface Skill {
  name: string;
  level: number;
}

export interface SkillListProps {
  title?: string;
  skills?: Skill[];
}

export default function SkillList({ title = "Skills", skills = [] }: SkillListProps) {
  return (
    <section className="np-skill-list">
      <h2 className="np-skill-list__title">{title}</h2>
      <ul className="np-skill-list__items">
        {skills.map((skill, index) => (
          <li key={index} className="np-skill-list__item">
            {skill.name} ({skill.level} %)
          </li>
        ))}
      </ul>
    </section>
  );
}
